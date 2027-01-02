//! Match SDK stream identity to the independently fetched channel roster.
//! The wire format and membership rule follow the original receiver.js and RosterTeam.
use super::*;

const LIMIT: usize = 512;
const PENDING_LIMIT: usize = 128;
const PENDING_TTL_MS: i64 = 15_000;

pub(super) fn metadata(sender: u32, bytes: &[u8]) -> Option<(String, bool)> {
    if sender == 0 || bytes.is_empty() || bytes.len() > 2048 { return None; }
    let data: V = serde_json::from_slice(bytes).ok()?;
    if text(&data["cid"]) != sender.to_string() { return None; }
    let uid = data["uid"].as_str()?;
    if uid.is_empty() || uid.len() > 128 { return None; }
    let muted = match data["m"].as_i64()? { 0 => false, 1 => true, _ => return None };
    Some((uid.to_owned(), muted))
}

impl Room {
    fn confirmed_rtc_ids(&self) -> HashSet<u32> {
        let uids: HashSet<_> = self.roster.iter().map(|m| m.uid.as_str()).collect();
        self.roster.iter().filter_map(|m| m.rtc).chain(self.roster.iter().filter_map(|m| m.profile_rtc))
            .chain(self.claims.iter().filter(|(_, uid)| uids.contains(uid.as_str())).map(|(id, _)| *id))
            .collect()
    }
    pub(super) fn trim_unknown(&mut self, at: i64) {
        let known = self.confirmed_rtc_ids();
        self.tracks.retain(|id, track| known.contains(id) || at.saturating_sub(track.last_seen) <= PENDING_TTL_MS);
        self.claims.retain(|id, _| self.tracks.contains_key(id));
    }
    fn ensure_track(&mut self, id: u32, recognized: bool, at: i64) -> bool {
        self.trim_unknown(at);
        if let Some(track) = self.tracks.get_mut(&id) { track.last_seen = at; return true; }
        let known = self.confirmed_rtc_ids();
        let pending: Vec<_> = self.tracks.iter().filter(|(id, _)| !known.contains(id)).collect();
        if self.tracks.len() >= LIMIT || !recognized && !known.contains(&id) && pending.len() >= PENDING_LIMIT {
            let Some(oldest) = pending.into_iter().min_by_key(|(_, t)| t.last_seen).map(|(id, _)| *id) else { return false };
            self.tracks.remove(&oldest);
            self.claims.remove(&oldest);
        }
        self.tracks.entry(id).or_default().last_seen = at;
        true
    }
    pub(super) fn update_roster(&mut self, input: &V, view: &Shared) {
        let values = input.as_array().or_else(|| input["members"].as_array());
        let mut ids = HashSet::new();
        let mut next = vec![];
        for item in values.into_iter().flatten().take(LIMIT) {
            let uid = text(&item["uid"]);
            if uid.is_empty() || item["inChannel"] == false || !ids.insert(uid.clone()) { continue; }
            let old = self.roster.iter().find(|member| member.uid == uid);
            let profile_rtc = numeric(&item["rtcUid"]).or_else(|| numeric(&item["pid"]))
                .or_else(|| numeric(&item["rtc"])).or_else(|| old.and_then(|m| m.profile_rtc));
            let name = s(&item["name"]);
            let name = if name.is_empty() || name == uid {
                old.filter(|m| !m.name.is_empty()).map_or(name, |m| m.name.as_str())
            } else { name };
            next.push(Member {
                uid, name:name.chars().take(160).collect(),rtc:None,muted:None,conflict:false,
                profile_rtc,profile_muted:item["micMuted"].as_bool(),
                declared_conflict:item["identityConflict"] == true,identity_source:"unresolved",
            });
        }
        let previous = std::mem::replace(&mut self.roster, next);
        // Remove claims for confirmed departures. Preserve a newly arrived
        // stream that is still waiting for its first REST roster update.
        self.claims.retain(|_, uid| ids.contains(uid) || !previous.iter().any(|m| m.uid == *uid));
        self.resolve(&previous, view);
        self.tracks.retain(|id, _| !previous.iter().any(|m| m.rtc == Some(*id) && !ids.contains(&m.uid)));
    }

    fn resolve(&mut self, previous: &[Member], view: &Shared) {
        let mut counts = HashMap::<u32, usize>::new();
        for member in &self.roster {
            if let Some(id) = member.profile_rtc { *counts.entry(id).or_default() += 1; }
        }
        for member in &mut self.roster {
            member.rtc = None;
            member.conflict = member.declared_conflict;
            member.identity_source = if member.conflict { "conflict" } else { "unresolved" };
            if member.conflict { continue; }
            let candidates: Vec<_> = self.claims.iter()
                .filter(|(id, uid)| **id != self.info.uid && **uid == member.uid)
                .map(|(id, _)| *id).collect();
            if !candidates.is_empty() {
                let preferred = member.profile_rtc.filter(|id| candidates.contains(id));
                let live: Vec<_> = candidates.iter().copied().filter(|id|
                    self.tracks.get(id).is_some_and(|t| t.connected && t.published)).collect();
                member.rtc = preferred.or_else(|| if live.len() == 1 { Some(live[0]) }
                    else if live.is_empty() && candidates.len() == 1 { Some(candidates[0]) } else { None });
                member.conflict = member.rtc.is_none();
                member.identity_source = match member.rtc {
                    Some(id) if member.profile_rtc == Some(id) => "profile+stream",
                    Some(_) => "stream",
                    None => "conflict",
                };
            } else if let Some(id) = member.profile_rtc {
                if id == self.info.uid || counts[&id] > 1 || self.claims.contains_key(&id) {
                    member.conflict = true;
                    member.identity_source = "conflict";
                } else {
                    member.rtc = Some(id);
                    member.identity_source = "profile";
                }
            }
            member.muted = member.rtc.and_then(|id| self.tracks.get(&id)).and_then(|t| t.muted)
                .or(member.profile_muted);
        }
        // Close buffered audio with its old identity before a stream is
        // reassigned, leaves the roster, becomes ambiguous or is muted.
        for old in previous {
            if let Some(id) = old.rtc {
                let next = self.roster.iter().find(|m| m.uid == old.uid && m.rtc == Some(id)
                    && !m.conflict && m.muted != Some(true));
                if next.is_none() {
                    if let Some(track) = self.tracks.get_mut(&id) { track.stop(old, &self.info, view); }
                }
            }
        }
    }

    pub(super) fn claim(&mut self, rtc: u32, uid: String, muted: bool, view: &Shared) {
        if rtc == 0 || rtc == self.info.uid { return; }
        let recognized = self.roster.iter().any(|m| m.uid == uid);
        if !self.ensure_track(rtc, recognized, now()) { return; }
        let previous = self.roster.clone();
        self.claims.insert(rtc, uid);
        let track = self.tracks.entry(rtc).or_default();
        track.muted = Some(muted);
        track.connected = true;
        self.resolve(&previous, view);
    }

    pub(super) fn media_event(&mut self, kind: i32, uid: u32, code: i32,
        samples: &[i16], at: i64, view: &Shared) {
        if uid == 0 || uid == self.info.uid { return; }
        if kind == 0 {
            if self.phase != "connected" { return; }
            if let Some(person) = self.roster.iter().find(|m| m.rtc == Some(uid) && !m.conflict) {
                if !self.tracks.contains_key(&uid) && self.tracks.len() >= LIMIT { return; }
                self.tracks.entry(uid).or_default().feed(samples, at, person, &self.info, view);
            }
            return;
        }
        if !matches!(kind, 2..=5) { return; }
        if !self.ensure_track(uid, false, at) { return; }
        let previous = self.roster.clone();
        let track = self.tracks.entry(uid).or_default();
        match kind {
            2 => track.connected = true,
            3 => {
                if let Some(person) = previous.iter().find(|m| m.rtc == Some(uid) && !m.conflict) {
                    track.stop(person, &self.info, view);
                }
                self.tracks.remove(&uid);
                self.claims.remove(&uid);
            }
            4 => track.muted = Some(code != 0),
            5 => {
                track.connected = true;
                track.published = matches!(code, 1 | 2 | 3);
                if !track.published {
                    if let Some(person) = previous.iter().find(|m| m.rtc == Some(uid) && !m.conflict) {
                        track.stop(person, &self.info, view);
                    }
                }
            }
            _ => {}
        }
        self.resolve(&previous, view);
    }
}

