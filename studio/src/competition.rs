use super::*;
use service::Live;
use tournaments::Tournaments;
fn running(l: &Live) -> bool {
    !l.demo && l.last > 0 && now() - l.last < 6000 && l.engine.raw["map"]["phase"] == "live"
}
impl Hub {
    pub fn sports(&self, m: &str, p: &str, b: &V) -> Reply {
        let (settings, frame, live) = {
            let l = lock(&self.live);
            if m != "GET" && l.compatibility["readOnly"] == true {
                return Err("SETTINGS_READ_ONLY:配置只读".into());
            }
            (l.settings.clone(), l.engine.frame.clone(), running(&l))
        };
        if m == "POST" && p == "/api/tournaments/import" {
            return self.prepare_tournament(b, &settings, live, false);
        }
        if p.starts_with("/api/tournaments") {
            let mut c = lock(&self.cups);
            let previous = c.clone();
            let result = c
                .request(m, p, b, &settings, &frame, live)
                .ok_or("404:无效的锦标赛接口")??;
            if m != "GET" {
                if let Err(e) = self.commit_cup(&mut c, &settings) {
                    c.rollback(previous)?;
                    return Err(e);
                }
            }
            return Ok(result);
        }
        let result = self
            .feeds
            .request(m, p, b, &settings, &frame)
            .ok_or("404:无效的推送接口")??;
        if m == "POST" && p == "/api/data-source/pull" {
            self.apply_feeds()?
        }
        Ok(result)
    }
    // Downloads must never hold either the GSI or fixture lock.
    fn prepare_tournament(&self, document: &V, settings: &V, live: bool, preserve: bool) -> Reply {
        let generation = self.generation.load(Ordering::Acquire);
        let mut candidate = lock(&self.cups).clone();
        let binding = candidate.binding();
        let out = candidate.import_document(document, settings, live, preserve)?;
        let mut current = lock(&self.cups);
        sync::write_guard(self, generation)?;
        if current.binding() != binding {
            return Err("WORK_COPY_CONFLICT:加载的比赛已改变".into());
        }
        // Keep any mid-download frame observations on the current fixture.
        if let Some(updated) = candidate.take_settings() {
            let mut store = lock(&self.store);
            if store.settings != *settings {
                return Err("WORK_COPY_CONFLICT:下载期间配置已改变".into());
            }
            store.apply(updated)?;
            self.refresh(&store)
        }
        current.accept_import(&candidate);
        Ok(out)
    }
    pub fn feed_state(&self, p: &str) -> V {
        self.feeds
            .request("GET", p, &V::Null, &V::Null, &V::Null)
            .and_then(|v| v.ok())
            .unwrap_or_default()
    }
    pub fn commit_cup(&self, c: &mut Tournaments, expected: &V) -> Result<(), String> {
        if let Some(next) = c.take_settings() {
            let mut s = lock(&self.store);
            if s.settings != *expected {
                return Err("WORK_COPY_CONFLICT:比赛配置已经改变，请重试".into());
            }
            s.apply(next)?;
            self.refresh(&s)
        }
        self.feeds.bind(&c.binding());
        if c.take_loaded() {
            self.feeds.reset();
            let mut l = lock(&self.live);
            let l = &mut *l;
            l.demo = false;
            l.last = 0;
            l.chat = chat::Chat::default();
            l.engine.reset(&l.settings, now());
            self.flush(l);
            self.output(l, "status", &self.status(l));
        }
        Ok(())
    }
    pub fn apply_feeds(&self) -> Result<(), String> {
        if !self.feeds.has_pending() {
            return Ok(());
        }
        let result = self.consume_feeds();
        self.feeds.finish_apply(&result)
    }
    fn consume_feeds(&self) -> Result<(), String> {
        let (settings, live) = {
            let l = lock(&self.live);
            (l.settings.clone(), running(&l))
        };
        if let Some((doc, follow)) = self.feeds.take_tournament() {
            let result = self.prepare_tournament(&doc, &settings, live, true)?;
            let mut c = lock(&self.cups);
            if follow {
                let cfg = lock(&self.live).settings.clone();
                c.follow(
                    text(&result, "tournamentId"),
                    text(&result, "broadcastMatchId"),
                    &cfg,
                    live,
                )?;
                self.commit_cup(&mut c, &cfg)?
            }
        }
        if let Some(next) = self.feeds.take_settings_for(&settings)? {
            let mut s = lock(&self.store);
            if s.settings != settings {
                return Err("WORK_COPY_CONFLICT:配置已经修改，请重新拉取".into());
            }
            s.apply(next)?;
            self.refresh(&s)
        }
        let mut c = lock(&self.cups);
        if let Some((id, url)) = self.feeds.take_standalone() {
            c.standalone_loaded(&id, &url, live)?;
            self.commit_cup(&mut c, &settings)?
        }
        while let Some((report, binding)) = self.feeds.take_report() {
            let cfg = lock(&self.live).settings.clone();
            c.on_report(&report, &binding, &cfg);
            self.commit_cup(&mut c, &cfg)?
        }
        Ok(())
    }
    pub fn feed_loop(self: &Arc<Self>) {
        let h = self.clone();
        thread::spawn(move || loop {
            thread::sleep(Duration::from_secs(1));
            {
                let l = lock(&h.live);
                h.feeds.tick(&l.settings)
            }
            if let Err(e) = h.apply_feeds() {
                log(&h.profile, &e)
            }
        });
    }
}
