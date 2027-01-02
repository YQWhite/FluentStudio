use super::*;
pub(super) fn wav(pcm: &[u8], rate: u32) -> Vec<u8> {
    let mut out = Vec::with_capacity(pcm.len() + 44);
    out.extend_from_slice(b"RIFF");
    out.extend_from_slice(&(pcm.len() as u32 + 36).to_le_bytes());
    out.extend_from_slice(b"WAVEfmt ");
    out.extend_from_slice(&16u32.to_le_bytes());
    out.extend_from_slice(&1u16.to_le_bytes());
    out.extend_from_slice(&1u16.to_le_bytes());
    out.extend_from_slice(&rate.to_le_bytes());
    out.extend_from_slice(&(rate * 2).to_le_bytes());
    out.extend_from_slice(&2u16.to_le_bytes());
    out.extend_from_slice(&16u16.to_le_bytes());
    out.extend_from_slice(b"data");
    out.extend_from_slice(&(pcm.len() as u32).to_le_bytes());
    out.extend_from_slice(pcm);
    out
}
pub(super) fn pcm(path: &Path) -> R<Vec<u8>> {
    if !regular(path) {
        return Err("录音已过期".into());
    }
    let mut data = vec![];
    fs::File::open(path)
        .map_err(err)?
        .take(2048001)
        .read_to_end(&mut data)
        .map_err(err)?;
    if data.len() < 44
        || data.len() > 2048000
        || &data[..4] != b"RIFF"
        || &data[8..12] != b"WAVE"
        || data[20..24] != [1, 0, 1, 0]
        || data[24..28] != 48000u32.to_le_bytes()
        || data[34..36] != [16, 0]
    {
        return Err("录音格式不可读取".into());
    }
    let mut cursor = 12;
    while cursor + 8 <= data.len() {
        let length = u32::from_le_bytes(data[cursor + 4..cursor + 8].try_into().unwrap()) as usize;
        if &data[cursor..cursor + 4] == b"data" {
            let start = cursor + 8;
            let end = (start + length).min(data.len());
            if (end - start) % 2 != 0 || end - start > 48000 * 40 {
                return Err("录音格式不可读取".into());
            }
            data.copy_within(start..end, 0);
            data.truncate(end - start);
            return Ok(data);
        }
        cursor += 8 + length + length % 2
    }
    Err("录音缺少音频数据".into())
}
pub(super) fn mix(clips: &[(PathBuf, i64)], start: f64, end: f64) -> R<(Vec<u8>, Vec<f64>)> {
    let deadline = std::time::Instant::now() + Duration::from_secs(15);
    let length = ((end - start) * 48.).ceil() as usize;
    let mut mix = vec![0f32; length];
    for (path, stamp) in clips {
        if std::time::Instant::now() > deadline {
            return Err("音轨合成超时，请缩短范围后重试".into());
        }
        let offset = ((*stamp as f64 - start) * 48. + 0.5).floor() as i64;
        let input = pcm(path)?;
        let skip = (-offset).max(0) as usize;
        let pos = (offset.max(0) as usize).min(length);
        for (out, bytes) in mix[pos..].iter_mut().zip(input.chunks_exact(2).skip(skip)) {
            *out += i16::from_le_bytes([bytes[0], bytes[1]]) as f32 / 32768.
        }
    }
    let peak = mix.iter().fold(0f32, |a, b| a.max(b.abs())) as f64;
    let gain = if peak > 0.96 { 0.96 / peak } else { 1. };
    let mut data = Vec::with_capacity(length * 2);
    let mut peaks = vec![];
    for chunk in mix.chunks(4800) {
        let mut level = 0f64;
        for sample in chunk {
            let scaled = *sample as f64 * gain;
            level = level.max(scaled.abs());
            data.extend_from_slice(
                &(((scaled * 32767. + 0.5).floor().clamp(-32768., 32767.)) as i16).to_le_bytes(),
            )
        }
        peaks.push((level * 1000.).round() / 1000.)
    }
    Ok((wav(&data, 48000), peaks))
}
pub(super) fn resample(bytes: &[u8]) -> Vec<u8> {
    let mut data = Vec::with_capacity(bytes.len() / 3);
    for samples in bytes.chunks_exact(6) {
        let sum = samples
            .chunks_exact(2)
            .map(|pair| i16::from_le_bytes([pair[0], pair[1]]) as i32)
            .sum::<i32>();
        data.extend_from_slice(&((sum as f64 / 3.).round() as i16).to_le_bytes())
    }
    wav(&data, 16000)
}
