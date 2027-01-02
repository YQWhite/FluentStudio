use super::*;
use std::collections::VecDeque;
const FRAME: usize = 960;
const MAX: usize = FRAME * 750;

#[derive(Default)]
pub(super) struct Track {
    pub connected: bool,
    pub published: bool,
    pub muted: Option<bool>,
    pub last: i64,
    pub last_seen: i64,
    pub speaking: bool,
    pub volume: f64,
    identity: String,
    partial: Vec<i16>,
    pre: VecDeque<i16>,
    samples: Vec<i16>,
    start: i64,
    last_speech: i64,
    noise: f64,
    onset: u8,
}
impl Track {
    pub fn feed(&mut self, pcm: &[i16], now: i64, person: &Member, room: &RoomInfo, view: &Shared) {
        if self.identity != person.uid {
            *self = Self {
                identity: person.uid.clone(),
                muted: self.muted,
                ..Default::default()
            }
        }
        self.connected = true;
        self.published = true;
        self.last = now;
        self.last_seen = now;
        if self.muted == Some(true) || person.muted == Some(true) || person.conflict {
            return;
        }
        self.partial.extend_from_slice(pcm);
        while self.partial.len() >= FRAME {
            let mut frame = [0i16; FRAME];
            frame.copy_from_slice(&self.partial[..FRAME]);
            self.partial.drain(..FRAME);
            let at = now - self.partial.len() as i64 / 48;
            self.vad(&frame, at);
            if self.speaking && self.samples.is_empty() {
                self.start = at - self.pre.len() as i64 / 48;
                self.samples.extend(self.pre.drain(..));
            }
            if !self.samples.is_empty() || self.speaking {
                self.samples.extend_from_slice(&frame);
                if !self.speaking || self.samples.len() >= MAX {
                    self.finish(person, room, view)
                }
            } else {
                if self.pre.len() >= FRAME * 10 {
                    self.pre.drain(..FRAME);
                }
                self.pre.extend(frame)
            }
        }
    }
    fn vad(&mut self, frame: &[i16; FRAME], at: i64) {
        // 20 ms RMS windows, adaptive noise floor and hangover for short syllable gaps.
        let rms =
            (frame.iter().map(|v| (*v as f64).powi(2)).sum::<f64>() / FRAME as f64).sqrt() / 32768.;
        self.volume = (rms * 6.).min(1.);
        if rms > (self.noise * 3.).clamp(0.008, 0.08) {
            self.onset = self.onset.saturating_add(1);
            if self.onset >= 2 || self.speaking {
                self.last_speech = at;
                self.speaking = true
            }
        } else {
            self.onset = 0;
            if !self.speaking {
                self.noise = self.noise * 0.96 + rms * 0.04
            }
            if at - self.last_speech > 220 {
                self.speaking = false
            }
        }
    }
    pub fn stop(&mut self, person: &Member, room: &RoomInfo, view: &Shared) {
        if self.identity == person.uid {
            self.finish(person, room, view)
        }
        self.samples.clear();
        self.partial.clear();
        self.pre.clear();
        self.speaking = false;
        self.volume = 0.;
        self.onset = 0;
    }
    fn finish(&mut self, person: &Member, room: &RoomInfo, view: &Shared) {
        if self.samples.len() < FRAME * 8 {
            self.samples.clear();
            return;
        }
        let id = Uuid::new_v4().to_string();
        let length = self.samples.len();
        let end = self.start + length as i64 / 48;
        let levels: Vec<_> = self
            .samples
            .chunks_exact(FRAME * 5)
            .map(|part| {
                let peak = part.iter().map(|v| v.unsigned_abs()).max().unwrap_or(0);
                ((peak as f64 / 32768.) * 1000.).round() / 1000.
            })
            .collect();
        let value = json!({"id":id,"bot":room.bot,"channel":room.channel,"uid":person.uid,"name":person.name,"start":self.start,"end":end,"peaks":levels});
        let pending = room.dir.join("pending-recordings");
        let destination = room.dir.join(format!("{id}.wav"));
        let save = || -> std::io::Result<()> {
            fs::create_dir_all(&pending)?;
            let pcm: Vec<u8> = self.samples.iter().flat_map(|v| v.to_le_bytes()).collect();
            let bytes = crate::listen::recording_wav(&pcm);
            let temp = room.dir.join(format!("{id}.wav.tmp"));
            fs::write(&temp, bytes)?;
            fs::rename(&temp, &destination)?;
            let tmp = pending.join(format!("{id}.tmp"));
            fs::write(&tmp, json!({"version":1,"recording":value}).to_string())?;
            fs::rename(tmp, pending.join(format!("{id}.json")))
        };
        if save().is_ok() {
            let mut shared = lock(view);
            if shared.recordings.len() < 4096 {
                shared.recordings.push(value)
            } else {
                shared.recording_error = "录音回调积压，已保留待恢复索引".into()
            }
        } else {
            lock(view).recording_error = "录音写入失败，请检查磁盘空间和目录权限。".into()
        }
        self.samples.clear()
    }
}
