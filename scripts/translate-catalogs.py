"""Fill missing catalog entries with installed offline CTranslate2/Argos models."""
import argparse, json, os, pathlib, re
os.environ.setdefault('OMP_NUM_THREADS', '4')
import ctranslate2
import sentencepiece

parser = argparse.ArgumentParser()
parser.add_argument('--models', required=True, type=pathlib.Path)
args = parser.parse_args()
root = pathlib.Path(__file__).resolve().parents[1]
directory = root / 'public' / 'locales'
catalogs = {file.stem: json.loads(file.read_text(encoding='utf-8')) for file in directory.glob('*.json')}
keys = list(catalogs['zh-CN']['messages'])

def clean_tokens(value, original):
    value = value.replace('\u2581', ' ')
    if not original[:1].isspace(): value = value.lstrip()
    if not original[-1:].isspace(): value = value.rstrip()
    return value

for locale, catalog in catalogs.items():
    if locale != 'zh-CN':
        catalog['messages'] = {key: clean_tokens(value, key) for key, value in catalog['messages'].items()}
overrides = {
    '账户与云同步': 'Account and cloud sync', '本地工作区': 'Local workspace',
    '登录确认码已过期': 'Sign-in code expired', '已登录': 'Signed in', '登录失败': 'Sign-in failed',
    '同步未完成': 'Sync incomplete', '已同步': 'Synced', '已保存': 'Saved',
    '已保存并同步至云端': 'Saved and synced to cloud', '已保存，云端同步失败': 'Saved; cloud sync failed',
    '保存失败': 'Save failed', '个人云同步': 'Personal cloud sync', '桌面客户端': 'Desktop client',
    '云服务连接异常': 'Cloud connection error', '云服务已连接': 'Cloud connected', '云服务未登录': 'Not signed in to cloud',
    '账户操作失败': 'Account action failed', '未登录 · 云同步关闭': 'Signed out · Cloud sync off',
    '账户与云同步设置': 'Account and cloud sync settings', '关闭账户与云同步': 'Close account and cloud sync',
    '已恢复本地配置': 'Local configuration restored', '旧配置备份': 'Legacy configuration backups', '恢复配置': 'Restore configuration',
    '本地备份独立保留，不影响云同步。恢复会替换当前个人配置。': 'Backups are stored separately and do not affect cloud sync. Restoring replaces your current personal configuration.',
    '未登录': 'Signed out', '本地': 'Local', '管理账户': 'Manage account', '退出登录': 'Sign out', '已退出登录': 'Signed out',
    '登录确认码': 'Sign-in code', '登录后可同步配置、画布与素材。': 'Sign in to sync settings, canvas and assets.',
    '快速前往': 'Quick navigation', '关闭搜索': 'Close search',
    '搜索页面、控件或选项': 'Search pages, controls or options', '搜索页面、控件或选项…': 'Search pages, controls or options…',
    '找到 {p0} 项{p1}': '{p0} results{p1}', '，显示前 {p0} 项': ', showing the first {p0}',
    '页面与功能': 'Pages and tools', '搜索结果': 'Search results', '页面': 'Page', '分区': 'Section', '选项': 'Option', '控件': 'Control',
    '选择 ': 'Select ', '定位后可修改设置': 'Jump to edit settings',
    '游戏与连接': 'Game and connections', '网站与数据': 'Websites and data', '客户端外观': 'Appearance',
    '语言与地区': 'Language and region', '配置与素材': 'Configuration and assets', '诊断与更新': 'Diagnostics and updates',
    '游戏数据连接': 'Game data connection', '开播检查': 'Preflight check', '关闭开播检查': 'Close preflight check',
    '窗口控制': 'Window controls', '最小化': 'Minimize', '最大化': 'Maximize', '还原窗口': 'Restore window', '关闭到托盘': 'Close to tray',
    '开启屏幕遮罩': 'Show screen overlay', '关闭屏幕遮罩': 'Hide screen overlay',
    '节目预览': 'Program preview', '导播工作台': 'Control room', '自动导播': 'Auto director',
    '击杀回放': 'Kill replay', '语音捕获': 'Voice capture', '局内互动': 'In-game interaction',
    '软件设置': 'Settings', '播出控制': 'Broadcast controls', '运镜': 'Camera movement',
    '登录 ShamiroCloud': 'Sign in with ShamiroCloud', '登录配对设备': 'Sign in to pair devices',
    '请在浏览器输入确认码。': 'Enter the code in your browser.',
    '确认码已复制，请在浏览器完成登录。': 'Code copied. Complete sign-in in your browser.',
    '登录用于云同步与团队协作，本地功能无需登录。': 'Sign in for cloud sync and teamwork. Local tools work without an account.',
}
placeholder = re.compile(r'(\{p\d+\})')
packages = {}
for folder in args.models.iterdir():
    metadata = folder / 'metadata.json'
    if metadata.exists():
        info = json.loads(metadata.read_text(encoding='utf-8'))
        packages[(info['from_code'], info['to_code'])] = folder

def translate(values, source, target):
    if not values:
        return []
    folder = packages[(source, target)]
    sp = sentencepiece.SentencePieceProcessor(model_file=str(folder / 'sentencepiece.model'))
    model = ctranslate2.Translator(str(folder / 'model'), device='cpu', compute_type='int8', inter_threads=1, intra_threads=4)
    segments = list(dict.fromkeys(part for text in values for part in placeholder.split(text) if part.strip() and not placeholder.fullmatch(part)))
    converted = {}
    for start in range(0, len(segments), 32):
        batch = segments[start:start + 32]
        results = model.translate_batch([sp.encode(text, out_type=str) for text in batch], beam_size=1, max_batch_size=32, max_decoding_length=300)
        converted.update({text: clean_tokens(sp.decode(result.hypotheses[0]), text) for text, result in zip(batch, results)})
    del model
    return [''.join(converted.get(part, part) for part in placeholder.split(text)) for text in values]

english = catalogs['en-US']['messages']
missing = [key for key in keys if key not in english and key not in overrides]
translated = translate([catalogs['zh-CN']['messages'][key] for key in missing], 'zh', 'en')
english.update(zip(missing, translated))
for key, value in overrides.items():
    if key in keys: english[key] = value
for locale, code in [('zh-TW', 'zt'), ('ja-JP', 'ja'), ('ko-KR', 'ko'), ('ru-RU', 'ru')]:
    catalog = catalogs[locale]['messages']
    missing = [key for key in keys if key not in catalog]
    catalog.update(zip(missing, translate([english[key] for key in missing], 'en', code)))
    print(locale, 'added', len(missing), flush=True)
for locale, catalog in catalogs.items():
    for key in keys:
        assert key in catalog['messages'] and catalog['messages'][key].strip(), (locale, key)
        assert sorted(set(re.findall(r'\{p\d+\}', key))) == sorted(set(re.findall(r'\{p\d+\}', catalog['messages'][key]))), (locale, key)
    (directory / (locale + '.json')).write_text(json.dumps(catalog, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
print('Offline catalog update complete.', flush=True)
