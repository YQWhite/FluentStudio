use super::*;
use std::{
    collections::HashMap,
    mem::size_of,
    ptr::{null, null_mut},
};
use windows_sys::Win32::System::Threading::GetActiveProcessorCount;
use windows_sys::Win32::{
    Graphics::Gdi::*,
    System::{Performance::*, Registry::*, SystemInformation::*},
};

pub(super) fn wide(v: &str) -> Vec<u16> {
    v.encode_utf16().chain([0]).collect()
}
fn decode(v: &[u16]) -> String {
    String::from_utf16_lossy(&v[..v.iter().position(|x| *x == 0).unwrap_or(v.len())])
}
fn registry(key: &str, name: &str) -> String {
    let mut buf = [0u16; 512];
    let mut size = (2 * buf.len()) as u32;
    if unsafe {
        RegGetValueW(
            HKEY_LOCAL_MACHINE,
            wide(key).as_ptr(),
            wide(name).as_ptr(),
            RRF_RT_REG_SZ,
            null_mut(),
            buf.as_mut_ptr().cast(),
            &mut size,
        )
    } == 0
    {
        decode(&buf).trim().into()
    } else {
        String::new()
    }
}
fn memory() -> MEMORYSTATUSEX {
    let mut v = MEMORYSTATUSEX {
        dwLength: size_of::<MEMORYSTATUSEX>() as u32,
        ..Default::default()
    };
    unsafe { GlobalMemoryStatusEx(&mut v) };
    v
}
pub fn metadata() -> V {
    let mut displays = vec![];
    let mut gpus = vec![];
    let mut drivers = vec![];
    for i in 0..64 {
        let mut display = DISPLAY_DEVICEW {
            cb: size_of::<DISPLAY_DEVICEW>() as u32,
            ..Default::default()
        };
        if unsafe { EnumDisplayDevicesW(null(), i, &mut display, 0) } == 0 {
            break;
        }
        if display.StateFlags & DISPLAY_DEVICE_ATTACHED_TO_DESKTOP == 0 {
            continue;
        }
        let gpu = decode(&display.DeviceString);
        if !gpus.contains(&gpu) {
            gpus.push(gpu);
            let path = decode(&display.DeviceKey);
            let driver = registry(
                path.strip_prefix("\\Registry\\Machine\\").unwrap_or(&path),
                "DriverVersion",
            );
            if !driver.is_empty() {
                drivers.push(driver);
            }
        }
        let mut mode = DEVMODEW {
            dmSize: size_of::<DEVMODEW>() as u16,
            ..Default::default()
        };
        if unsafe {
            EnumDisplaySettingsW(
                display.DeviceName.as_ptr(),
                ENUM_CURRENT_SETTINGS,
                &mut mode,
            )
        } != 0
        {
            displays.push(format!(
                "{}×{} @ {}Hz",
                mode.dmPelsWidth, mode.dmPelsHeight, mode.dmDisplayFrequency
            ));
        }
    }
    let cores = unsafe { GetActiveProcessorCount(0xffff) };
    json!({"os":registry(r"SOFTWARE\Microsoft\Windows NT\CurrentVersion","CurrentBuildNumber"),"arch":"x64","ramBytes":memory().ullTotalPhys,"logicalCores":cores,"cpu":registry(r"HARDWARE\DESCRIPTION\System\CentralProcessor\0","ProcessorNameString"),"gpu":gpus.join(" / "),"drivers":drivers.join(" / "),"display":displays.join(" / ")})
}
pub struct Counters {
    query: PDH_HQUERY,
    cpu: PDH_HCOUNTER,
    gpu: PDH_HCOUNTER,
}
impl Drop for Counters {
    fn drop(&mut self) {
        if !self.query.is_null() {
            unsafe {
                PdhCloseQuery(self.query);
            }
        }
    }
}
impl Counters {
    pub fn new() -> Self {
        let mut out = Self {
            query: null_mut(),
            cpu: null_mut(),
            gpu: null_mut(),
        };
        unsafe {
            if PdhOpenQueryW(null(), 0, &mut out.query) == 0 {
                PdhAddEnglishCounterW(
                    out.query,
                    wide(r"\Processor Information(*)\% Processor Time").as_ptr(),
                    0,
                    &mut out.cpu,
                );
                PdhAddEnglishCounterW(
                    out.query,
                    wide(r"\GPU Engine(*)\Utilization Percentage").as_ptr(),
                    0,
                    &mut out.gpu,
                );
                PdhCollectQueryData(out.query);
            }
        }
        out
    }
    pub fn sample(&mut self) -> (V, V, V, Vec<V>) {
        let m = memory();
        let ram = if m.ullTotalPhys > 0 {
            metric(
                100. * (1. - m.ullAvailPhys as f64 / m.ullTotalPhys as f64),
                100.,
            )
        } else {
            V::Null
        };
        let mut cores = vec![];
        let mut cpu = V::Null;
        let mut gpu = V::Null;
        if !self.query.is_null() && unsafe { PdhCollectQueryData(self.query) } == 0 {
            for (name, n) in values(self.cpu) {
                if name == "_Total" {
                    cpu = metric(n, 100.)
                } else if let Some((a, b)) = name.split_once(',') {
                    if let (Ok(group), Ok(index)) = (a.parse::<usize>(), b.parse::<usize>()) {
                        cores.push(((group, index), json!(n.clamp(0., 100.).round() as u32)))
                    }
                }
            }
            let mut groups = HashMap::new();
            for (name, n) in values(self.gpu) {
                if let Some((_, key)) = name.strip_prefix("pid_").and_then(|x| x.split_once('_')) {
                    *groups.entry(key.to_owned()).or_insert(0.) += n;
                }
            }
            if let Some(n) = groups.into_values().reduce(f64::max) {
                gpu = metric(n, 100.)
            }
        }
        cores.sort_by_key(|x| x.0);
        (
            cpu,
            ram,
            gpu,
            cores.into_iter().take(256).map(|x| x.1).collect(),
        )
    }
}
fn values(counter: PDH_HCOUNTER) -> Vec<(String, f64)> {
    let mut out = vec![];
    if counter.is_null() {
        return out;
    }
    let (mut size, mut count) = (0, 0);
    unsafe {
        PdhGetFormattedCounterArrayW(counter, PDH_FMT_DOUBLE, &mut size, &mut count, null_mut());
        if size == 0 || size > 16 * 1024 * 1024 {
            return out;
        }
        // PDH returns one aligned buffer with records followed by UTF-16 names.
        let mut data = vec![0u64; (size as usize).div_ceil(8)];
        let ptr = data.as_mut_ptr().cast::<PDH_FMT_COUNTERVALUE_ITEM_W>();
        if PdhGetFormattedCounterArrayW(counter, PDH_FMT_DOUBLE, &mut size, &mut count, ptr) != 0
            || count as usize * size_of::<PDH_FMT_COUNTERVALUE_ITEM_W>() > data.len() * 8
        {
            return out;
        }
        let start = data.as_ptr() as usize;
        let end = start + data.len() * 8;
        for item in std::slice::from_raw_parts(ptr, count as usize) {
            let name = item.szName as usize;
            if item.FmtValue.CStatus > 1 || name < start || name >= end || name % 2 != 0 {
                continue;
            }
            let value = item.FmtValue.Anonymous.doubleValue;
            if !value.is_finite() {
                continue;
            }
            let buf = std::slice::from_raw_parts(item.szName, ((end - name) / 2).min(1024));
            out.push((decode(buf), value));
        }
    }
    out
}
