"""Merge calibrated CamPacks shots to a copy of a Fluent Studio export. No client access."""

import argparse
import hashlib
import io
import json
import math
import re
import sys
import zipfile
from pathlib import Path

MIB = 1024 * 1024
ROOT = Path(__file__).resolve().parents[2]
DEFAULT = ROOT / "observer-assets" / "data" / "cinematics.json"
KNOWN = Path(__file__).with_name("previous-presets.json")
# Only update a global value when it still has the 2.11.8 stock value.
STOCK = {"defaultLookaheadSec": 1.5, "maxChainDepth": 0, "autoQueueAnyMatchingZone": True}


def check(ok, message):
    if not ok:
        raise ValueError(message)


def sha(b):
    return hashlib.sha256(b).hexdigest()


def encode(obj):
    return (
        json.dumps(obj, ensure_ascii=False, allow_nan=False, separators=(",", ":")) + "\n"
    ).encode("utf-8")


def validate_zip(z):
    records = z.infolist()
    check(2 <= len(records) <= 5002, "完整配置包的文件数无效")
    names = set()
    for info in records:
        name = info.filename
        ceiling = {"settings.json": 16, "manifest.json": 4}.get(name, 64)
        check(
            name in ("settings.json", "manifest.json")
            or re.fullmatch(
                r"assets/[0-9a-f]{64}\.(?:png|jpe?g|webp|gif|avif|bmp|svg|ttf|otf|woff2?|wav|mp3|ogg|flac|m4a)",
                name,
            ),
            "含未知文件",
        )
        check(
            0 < info.file_size <= ceiling * MIB
            and name.lower() not in names
            and (info.external_attr >> 16) & 0xF000 in (0, 0x8000),
            "存在过大、重复或无效的包内文件",
        )
        names.add(name.lower())
    check(
        {"settings.json", "manifest.json"} <= names
        and sum(i.file_size for i in records) <= 512 * MIB,
        "完整配置包缺少必要文件或已超限",
    )
    manifest = json.loads(z.read("manifest.json"))
    check(
        manifest.get("format") == "fluent-studio-complete-config" and manifest.get("version") == 1,
        "不支持的完整配置包版本",
    )
    settings = z.read("settings.json")
    check(sha(settings) == manifest.get("settingsSha256"), "原配置校验失败")
    check(
        isinstance(manifest.get("assets"), list) and len(manifest["assets"]) <= 5000, "素材清单无效"
    )
    sizes = {}
    for asset in manifest["assets"]:
        parts = asset["path"].split("/")
        check(
            2 <= len(parts) <= 6
            and parts[0] == "uploads"
            and len(asset["path"]) <= 240
            and all(
                re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._ -]{0,127}", s)
                and not s.endswith((".", " "))
                and not re.match(
                    r"^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)", s, re.IGNORECASE
                )
                for s in parts[1:]
            ),
            "素材路径无效",
        )
        n = asset["entry"]
        check(
            n in names
            and n == "assets/" + asset["sha256"] + Path(asset["path"]).suffix.lower()
            and n.startswith("assets/"),
            "素材清单与文件不符",
        )
        check(asset["size"] == z.getinfo(n).file_size, "素材大小不符")
        if n not in sizes:
            check(sha(z.read(n)) == asset["sha256"], "素材校验失败")
            sizes[n] = asset["size"]
    check(set(sizes) == names - {"settings.json", "manifest.json"}, "存在未列入清单的素材")
    return manifest, json.loads(settings)


def canon(z):
    if isinstance(z, list):
        return list(map(canon, z))
    if isinstance(z, dict):
        return {k: canon(v) for k, v in z.items()}
    if isinstance(z, float) and z.is_integer():
        return int(z)
    return z


def digest(z):
    return sha(
        json.dumps(canon(z), ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode()
    )


def merge(export, maps=(), output=None, keep_settings=False):
    known = json.loads(KNOWN.read_text(encoding="utf-8"))
    new = json.loads(DEFAULT.read_text(encoding="utf-8-sig"))
    check(
        new["schemaVersion"] == 4 and isinstance(new["cinematics"], list), "预设库需要使用 v4 格式"
    )
    # Never reinstall the original 18 or restore any user-deleted stock camera.
    new["cinematics"] = [
        z for z in new["cinematics"] if z["id"] in known and z["source"] == "mulnx-campacks"
    ]
    check(
        len(new["cinematics"]) == len(known) == 62
        and {z["id"] for z in new["cinematics"]} == set(known),
        "找不到本版 62 条运镜，请检查项目资源",
    )
    requested = {"de_" + m.lower().removeprefix("de_") for m in maps}
    check(requested <= {z["map"] for z in new["cinematics"]}, "指定的地图名未在预设库中找到")
    check(
        export.suffix.lower() == ".fluentconfig" and 22 <= export.stat().st_size <= 256 * MIB,
        "需要 Fluent Studio 导出的 .fluentconfig 文件",
    )
    target = output or export.with_name(export.stem + "-CamPacks-Auto.fluentconfig")
    check(
        target.suffix.lower() == ".fluentconfig" and not target.exists(),
        "请使用尚不存在的 .fluentconfig 输出路径",
    )
    buf = io.BytesIO()
    with zipfile.ZipFile(export) as z:
        manifest, settings = validate_zip(z)
        extras = settings.get("configurationExtras") or {}
        obs = extras.get("observer")
        check(
            extras.get("version") == 1 and isinstance(obs, dict) and obs.get("version") == 1,
            "配置包没有可合并的 AI 导播配置，请先在 Fluent 打开自动导播再导出完整配置",
        )
        old = obs["cinematics"]
        check(
            old.get("schemaVersion") == 4 and isinstance(old.get("cinematics"), list),
            "原导播预设版本不兼容",
        )
        zones = old["cinematics"]
        check(
            isinstance(old["settings"], dict)
            and all(
                isinstance(z.get("id"), str)
                and z["id"]
                and isinstance(z.get("cameras"), list)
                and len(z["cameras"]) <= 64
                for z in zones
            ),
            "现有点位格式异常",
        )
        ids = {z["id"] for z in zones}
        check(len(zones) == len(ids), "原配置有重复点位 ID")
        positions = {entry["id"]: i for i, entry in enumerate(zones)}
        chosen = [
            entry for entry in new["cinematics"] if not requested or entry["map"] in requested
        ]
        chosen_ids = {v["id"] for v in chosen}
        check(len(chosen_ids) == len(chosen), "新库点位 ID 重复")
        # A partial CamPacks set can already reference a missing sibling.
        # Recognise the original links, but never activate an unrelated custom rule.
        templates = {entry["id"]: entry for entry in chosen}
        referenced = set()
        for saved in zones:
            template = templates.get(saved["id"], {})
            if saved.get("source") != "mulnx-campacks" or saved.get("map") != template.get("map"):
                template = {}
            for rule in saved.get("chainRules", []):
                if rule not in template.get("chainRules", []):
                    referenced.add(rule.get("targetZoneId"))
            for rule in saved.get("suppressionRules", []):
                if rule not in template.get("suppressionRules", []):
                    referenced.update(rule.get("targetZoneIds", []))
        added = updated = skipped = 0
        touched = []
        for entry in chosen:
            uid = entry["id"]
            check(
                uid in known and uid.startswith("mulnx_") and entry["source"] == "mulnx-campacks",
                "预设来源不符",
            )
            check(1 <= len(entry["cameras"]) <= 64, "机位数量超限")
            for c in entry["cameras"]:
                check(
                    0.3 <= c["camera"]["durationSec"] <= 180 and 2 <= len(c["waypoints"]) <= 2500,
                    "时长或航点数量超限",
                )
                check(
                    all(
                        math.isfinite(w[k])
                        for w in c["waypoints"]
                        for k in ("x", "y", "z", "rX", "rY", "rZ", "fov")
                    ),
                    "航点包含无效数字",
                )
            if uid in positions:
                prev = zones[positions[uid]]
                if prev == entry:
                    skipped += 1
                    continue
                if digest(prev) not in known[uid]:
                    print(f"保留原有自定义点位 {prev.get('name', uid)}")
                    skipped += 1
                    continue
                zones[positions[uid]] = entry
                updated += 1
            else:
                check(
                    uid not in referenced, "原配置中有规则引用了即将添加的点位，请核对该自定义规则"
                )
                positions[uid] = len(zones)
                zones.append(entry)
                added += 1
            touched.append(entry)
        check(len(zones) <= 250, "合并后点位超出 250 个，请只选部分地图")
        if not touched:
            print("所有点位均已存在或含自定义修改，未生成文件。")
            return None
        for entry in touched:

            def usable(uid, cam=None, entry=entry):
                if uid not in positions or uid not in chosen_ids or uid == entry["id"]:
                    return False
                other = zones[positions[uid]]
                if other["map"] != entry["map"] or not other["enabled"]:
                    return False
                return any(
                    c.get("enabled", True)
                    and len(c["waypoints"]) >= 2
                    and (not cam or c["id"] == cam)
                    for c in other["cameras"]
                )

            # 不让新规则调用被用户停用或删除过机位的目标。
            filtered = [
                r for r in entry["chainRules"] if usable(r["targetZoneId"], r.get("targetCameraId"))
            ]
            if len(filtered) != len(entry["chainRules"]):
                print("已跳过指向不可用目标的衔接", entry["name"])
            entry["chainRules"] = filtered
            for rule in entry["suppressionRules"]:
                rule["targetZoneIds"] = [uid for uid in rule["targetZoneIds"] if usable(uid)]
            entry["suppressionRules"] = [r for r in entry["suppressionRules"] if r["targetZoneIds"]]
        if not keep_settings and any(e["enabled"] for e in touched):
            # 不更改总开关、暂停开关、预测阈值、已有机位或用户的自定义模型。
            for key, default in STOCK.items():
                value = old["settings"].get(key, default)
                if value == default and isinstance(value, bool) == isinstance(default, bool):
                    old["settings"][key] = new["settings"][key]
                    print(f"更新默认参数 {key} = {new['settings'][key]}")
        data = encode(settings)
        manifest["settingsSha256"] = sha(data)
        meta = encode(manifest)
        check(
            len(data) <= 16 * MIB
            and len(meta) <= 4 * MIB
            and len(data) + len(meta) + sum(a["size"] for a in manifest["assets"]) <= 512 * MIB,
            "合并结果超出完整配置包容量，请减少地图",
        )
        with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED) as out:
            out.writestr("settings.json", data)
            for name in z.namelist():
                if name.startswith("assets/"):
                    out.writestr(name, z.read(name))
            out.writestr("manifest.json", meta)
    check(buf.tell() <= 256 * MIB, "生成的完整配置包超过 256 MiB")
    with zipfile.ZipFile(buf) as verify:
        check(validate_zip(verify) == (manifest, settings), "生成结果复核失败")
    with target.open("xb") as handle:
        handle.write(buf.getbuffer())
    print(
        f"新增 {added} 个点位，升级 {updated} 个旧版点位，保留 {skipped} 个已有点位。原文件保持不变。\n{target.resolve()}"
    )
    return target


if __name__ == "__main__":
    parser = argparse.ArgumentParser(
        description="合并自动运镜到 Fluent Studio 导出包副本，保留自定义点位。"
    )
    parser.add_argument("export", type=Path, help="已导出的 .fluentconfig 文件")
    parser.add_argument("--maps", nargs="+", default=[], help="只添加指定地图，如 dust2 mirage")
    parser.add_argument(
        "--output", type=Path, help="新 .fluentconfig 文件路径，默认在原文件旁加 -CamPacks-Auto"
    )
    parser.add_argument(
        "--keep-settings",
        action="store_true",
        help="保留原有全局运镜参数，包括预测时间和同图排队策略",
    )
    args = parser.parse_args()
    try:
        merge(args.export, args.maps, args.output, args.keep_settings)
    except (
        OSError,
        ValueError,
        KeyError,
        TypeError,
        AttributeError,
        zipfile.BadZipFile,
        RuntimeError,
        OverflowError,
        IndexError,
    ) as e:
        sys.exit(f"合并未完成，{e}")
