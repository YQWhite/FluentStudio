use super::*;
use validate::{int, range, text};
pub(super) struct Lease {
    id: String,
    expires: u64,
    priority: u8,
}
impl Store {
    pub(super) fn media_lease(&mut self, path: &str, b: &V) -> R {
        let id = s(&b["clientId"]);
        check!(re!(r"(?i)^[a-f0-9-]{36}$").is_match(id), "音频输出标识无效");
        if path.ends_with("release") {
            for l in &mut self.leases {
                if l.as_ref().is_some_and(|v| v.id == id) {
                    *l = None;
                }
            }
            return Ok(json!({"ok":true}));
        }
        let (idx, priority) = match b.get("output").map(s).unwrap_or("fallback") {
            "fallback" => (0, 0),
            "main" => (0, 1),
            "obs" => (0, 2),
            "system" => (1, 0),
            _ => return Err("音频输出类型无效".into()),
        };
        let t = now();
        let l = &mut self.leases[idx];
        if l.as_ref()
            .is_none_or(|x| x.expires <= t || x.id == id || x.priority < priority)
        {
            *l = Some(Lease {
                id: id.into(),
                expires: t + 5000,
                priority,
            });
        }
        let l = l.as_ref().unwrap();
        Ok(json!({"owner":l.id==id,"expiresAt":l.expires}))
    }
    pub(super) fn upload(&mut self, path: &str, q: &V, b: &V, raw: &[u8]) -> R {
        self.writable()?;
        let small = matches!(path, "/api/fonts" | "/api/assets");
        let font = path == "/api/fonts";
        let decoded;
        let (bytes, ext, mime) = if small {
            let url = s(&b[if font { "dataUrl" } else { "data" }]);
            let (header, encoded) = url.split_once(";base64,").ok_or("上传格式无效")?;
            check!(encoded.len() <= MIB * 4 / 3 + 4, "文件应小于 1 MB");
            decoded = STANDARD.decode(encoded).map_err(err)?;
            check!(
                (if font { 32 } else { 12 }..=MIB).contains(&decoded.len()),
                "文件长度无效"
            );
            let ext = if font {
                check!(re!(r"^data:(?:font/(?:ttf|otf|woff2?)|application/(?:octet-stream|x-font-ttf|x-font-otf|font-woff|vnd.ms-opentype))$").is_match(header),"仅支持 TTF、OTF、WOFF、WOFF2 字体");
                font_type(&decoded).ok_or("字体文件内容无效")?
            } else {
                let ext = match header {
                    "data:image/png" => "png",
                    "data:image/jpeg" => "jpg",
                    "data:image/webp" => "webp",
                    _ => return Err("仅支持 PNG、JPEG、WebP 格式".into()),
                };
                check!(
                    image_type(&decoded).is_some_and(|t| t.0 == ext),
                    "图片文件内容与格式不一致"
                );
                ext
            };
            (decoded.as_slice(), ext, "")
        } else if path == "/api/audio" {
            let name = s(&q["name"]);
            check!(
                name.encode_utf16().count() <= 200
                    && !name.contains(['\\', '/'])
                    && !name.chars().any(char::is_control),
                "音频文件名无效"
            );
            let (ext, mime) =
                audio_type(raw).ok_or("音频内容无效或已损坏，仅支持 WAV、MP3、OGG、FLAC、M4A")?;
            check!(
                name.is_empty() || name.to_lowercase().ends_with(&format!(".{ext}")),
                "音频文件内容与扩展名不一致"
            );
            (raw, ext, mime)
        } else {
            check!(raw.len() >= 12, "图片内容无效");
            let (ext, mime) = image_type(raw).ok_or("图片内容无效")?;
            (raw, ext, mime)
        };
        let digest = hash(bytes);
        let key = if small { &digest[..24] } else { &digest };
        let file = format!("{key}.{ext}");
        let dir = self.data.join("uploads");
        archive::no_link(&dir)?;
        let target = dir.join(&file);
        if target.try_exists().map_err(err)? {
            archive::no_link(&target)?;
            check!(
                fs::metadata(&target).map_err(err)?.len() == bytes.len() as u64
                    && hash(&fs::read(&target).map_err(err)?) == digest,
                "现有素材冲突"
            );
        } else {
            atomic_write(&target, bytes)?
        }
        let reference = format!("/uploads/{file}");
        if font {
            return Ok(json!({"path":reference,"family":format!("FluentCustom_{key}")}));
        }
        if small {
            return Ok(json!({"path":reference}));
        }
        let mut result = json!({"path":reference,"mime":mime,"size":bytes.len(),"sha256":digest});
        if path == "/api/client-background" {
            if q["migrate"] != "1" || self.extras.get("clientBackground").is_none() {
                self.set_extra("clientBackground", json!(reference))?;
            }
            result["path"] = self.extras["clientBackground"].clone();
        }
        Ok(result)
    }
}
pub fn validate(m: &V) -> R<()> {
    check!(canvas::keys(m,"version enabled volume fadeInMs fadeOutMs pause roundWin rules")
        &&canvas::keys(&m["pause"],"enabled splitKinds splitSides resume asset technical tactical CT T when fadeInMs fadeOutMs")
        &&canvas::keys(&m["roundWin"],"enabled splitMatchWin asset matchWin when"),"音频配置包含无效字段");
    for k in ["fadeInMs", "fadeOutMs"] {
        check!(
            int(&m[k], 0, 15000) && m["pause"].get(k).is_none_or(|v| int(v, 0, 60000)),
            "淡入淡出时间无效"
        );
    }
    let rules = arr(&m["rules"]);
    check!(rules.len() <= 32, "音轨超过 32 条");
    let mut ids = HashSet::new();
    for r in rules {
        check!(
            canvas::keys(r, "id name asset when trigger loop resume volume priority"),
            "音轨配置包含未知字段"
        );
        check!(
            re!(r"^media_[A-Za-z0-9_-]{1,80}$").is_match(s(&r["id"]))
                && ids.insert(s(&r["id"]))
                && text(&r["name"], 80)
                && !s(&r["name"]).trim().is_empty()
                && matches!(s(&r["trigger"]), "enter" | "while")
                && r["loop"].is_boolean()
                && r["resume"].is_boolean()
                && int(&r["priority"], 0, 100)
                && range(&r["volume"], 0., 1.)
                && r.get("when").is_some()
                && r["asset"].is_string(),
            "音轨参数无效"
        );
    }
    for o in rules.iter().chain([&m["pause"], &m["roundWin"]]) {
        for key in ["asset", "technical", "tactical", "CT", "T", "matchWin"] {
            if let Some(v) = o.get(key) {
                check!(
                    v == ""
                        || text(v, 240)
                            && re!(
                                r"(?i)^/(uploads|assets)/[a-z0-9_./-]+\.(wav|mp3|ogg|flac|m4a)$"
                            )
                            .is_match(s(v))
                            && !s(v).contains(".."),
                    "音频素材路径无效"
                );
            }
        }
        if let Some(expr) = o.get("when") {
            canvas::expression(expr)?;
        }
    }
    Ok(())
}
fn font_type(b: &[u8]) -> Option<&'static str> {
    Some(match b.get(..4)? {
        b"wOF2" => "woff2",
        b"wOFF" => "woff",
        b"OTTO" => "otf",
        b"\0\x01\0\0" | b"true" => "ttf",
        _ => return None,
    })
}
pub(super) fn image_type(b: &[u8]) -> Option<(&'static str, &'static str)> {
    let head = &b[..b.len().min(4096)];
    Some(if head.starts_with(b"\x89PNG\r\n\x1a\n") {
        ("png", "image/png")
    } else if head.starts_with(b"\xff\xd8") {
        ("jpg", "image/jpeg")
    } else if head.starts_with(b"RIFF") && head.get(8..12) == Some(b"WEBP") {
        ("webp", "image/webp")
    } else if head.starts_with(b"GIF87a") || head.starts_with(b"GIF89a") {
        ("gif", "image/gif")
    } else if head.starts_with(b"BM") {
        ("bmp", "image/bmp")
    } else if head.starts_with(b"\0\0\x01\0") {
        ("ico", "image/x-icon")
    } else if head.get(4..8) == Some(b"ftyp")
        && head.windows(4).any(|x| matches!(x, b"avif" | b"avis"))
    {
        ("avif", "image/avif")
    } else if re!(r"(?is)^\x{feff}?\s*(?:<\?xml[^>]*>\s*)?(?:<!--.*?-->\s*)*<svg(?:\s|>)")
        .is_match(&String::from_utf8_lossy(head))
        && safe_svg(b)
    {
        ("svg", "image/svg+xml")
    } else {
        return None;
    })
}
fn safe_svg(b: &[u8]) -> bool {
    let Ok(v) = std::str::from_utf8(b) else {
        return false;
    };
    !re!(r"(?i)<\s*(script|foreignObject|iframe|object|embed)\b|\bon[a-z]+\s*=|<!\s*(?:ENTITY|DOCTYPE)|@import|expression\s*\(").is_match(v)
    &&re!(r#"(?i)(?:(?:href|src)\s*=\s*|url\s*\(\s*)["']?([^"'\s)>]+)"#).captures_iter(v).all(|c|re!(r"^#[A-Za-z0-9_.:-]+$").is_match(&c[1]))
}
pub fn inspect(ext: &str, b: &[u8]) -> bool {
    b.len() >= 4
        && (font_type(b) == Some(ext)
            || image_type(b).is_some_and(|x| x.0 == ext || ext == "jpeg" && x.0 == "jpg")
            || audio_type(b).is_some_and(|x| x.0 == ext))
}
fn le(b: &[u8]) -> Option<usize> {
    Some(u32::from_le_bytes(b.get(..4)?.try_into().ok()?) as usize)
}
fn audio_type(b: &[u8]) -> Option<(&'static str, &'static str)> {
    if b.len() < 24 {
        return None;
    }
    match &b[..4] {
        b"RIFF" => {
            if b.len() < 44 || le(&b[4..])? + 8 != b.len() || &b[8..12] != b"WAVE" {
                return None;
            }
            let (mut fmt, mut data, mut i) = (false, false, 12);
            while i < b.len() {
                let head = b.get(i..i + 8)?;
                let n = le(&head[4..])?;
                let body = b.get(i + 8..i + 8 + n)?;
                if &head[..4] == b"fmt " {
                    let u16le = |i: usize| u16::from_le_bytes([body[i], body[i + 1]]);
                    if n < 16
                        || !matches!(u16le(0), 1 | 3 | 0xfffe)
                        || !(1..=8).contains(&u16le(2))
                        || !(8000..=384000).contains(&le(&body[4..])?)
                        || u16le(12) == 0
                    {
                        return None;
                    }
                    fmt = true
                } else if &head[..4] == b"data" && n > 0 {
                    data = true
                }
                i += 8 + n + n % 2;
            }
            (fmt && data).then_some(("wav", "audio/wav"))
        }
        b"OggS" => {
            let mut i = 0;
            while i < b.len() {
                let head = b.get(i..i + 27)?;
                if &head[..5] != b"OggS\0" {
                    return None;
                }
                let start = i + 27 + head[26] as usize;
                let n: usize = b.get(i + 27..start)?.iter().map(|x| *x as usize).sum();
                let body = b.get(start..start + n)?;
                if i == 0
                    && (head[5] & 2 == 0
                        || !(n >= 19 && body.starts_with(b"OpusHead")
                            || n >= 30 && body.starts_with(b"\x01vorbis")))
                {
                    return None;
                }
                i = start + n
            }
            Some(("ogg", "audio/ogg"))
        }
        b"fLaC" => {
            if b.len() < 44 || b[4] & 127 != 0 || &b[5..8] != b"\0\0\x22" {
                return None;
            }
            let mut i = 4;
            loop {
                let header = u32::from_be_bytes(b.get(i..i + 4)?.try_into().ok()?);
                i += 4 + (header & 0xffffff) as usize;
                if header >> 31 == 1 {
                    break;
                }
            }
            (*b.get(i)? == 255 && *b.get(i + 1)? & 252 == 248).then_some(("flac", "audio/flac"))
        }
        _ if &b[4..8] == b"ftyp" => {
            let mut flags = 0;
            mp4(b, 0, &mut 0, &mut flags)?;
            (flags == 7).then_some(("m4a", "audio/mp4"))
        }
        _ if b.starts_with(b"ID3") || b[0] == 255 && b[1] & 224 == 224 => {
            let start = if b.starts_with(b"ID3") {
                if !(2..=4).contains(&b[3]) || b[6..10].iter().any(|n| *n >= 128) {
                    return None;
                }
                10 + b[6..10].iter().fold(0usize, |n, v| (n << 7) + *v as usize)
                    + if b[3] == 4 && b[5] & 16 != 0 { 10 } else { 0 }
            } else {
                0
            };
            for i in start..(start + 4093).min(b.len() - 3) {
                let (v, r, sr) = (
                    (b[i + 1] >> 3) & 3,
                    (b[i + 2] >> 4) as usize,
                    ((b[i + 2] >> 2) & 3) as usize,
                );
                if b[i] != 255
                    || b[i + 1] & 224 != 224
                    || v == 1
                    || b[i + 1] & 6 != 2
                    || r == 0
                    || r == 15
                    || sr == 3
                {
                    continue;
                }
                let rate = if v == 3 {
                    [
                        0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320,
                    ]
                } else {
                    [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160]
                }[r];
                let sample = [44100, 48000, 32000][sr] / [4, 0, 2, 1][v as usize];
                let length = if v == 3 { 144000 } else { 72000 } * rate / sample
                    + ((b[i + 2] >> 1) & 1) as usize;
                if length >= 24 && i + length <= b.len() {
                    return Some(("mp3", "audio/mpeg"));
                }
            }
            None
        }
        _ => None,
    }
}
fn mp4(mut b: &[u8], depth: usize, count: &mut usize, flags: &mut u8) -> Option<()> {
    if depth > 8 {
        return None;
    }
    while !b.is_empty() {
        *count += 1;
        if *count > 10000 {
            return None;
        }
        let mut size = u32::from_be_bytes(b.get(..4)?.try_into().ok()?) as usize;
        let kind = b.get(4..8)?;
        let mut head = 8;
        if size == 1 {
            size = u64::from_be_bytes(b.get(8..16)?.try_into().ok()?) as usize;
            head = 16
        }
        if size == 0 {
            size = b.len()
        }
        let body = b.get(head..size)?;
        match kind {
            b"ftyp" if body.len() >= 8 => *flags |= 1,
            b"mdat" if !body.is_empty() => *flags |= 2,
            b"hdlr" if body.len() >= 12 => match &body[8..12] {
                b"soun" => *flags |= 4,
                b"vide" => return None,
                _ => {}
            },
            b"moov" | b"trak" | b"mdia" | b"minf" | b"stbl" => mp4(body, depth + 1, count, flags)?,
            _ => {}
        }
        b = &b[size..];
    }
    Some(())
}
