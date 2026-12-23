#if !UNINSTALLER
using System;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;

namespace FluentStudioInstaller
{
    internal static class NativeInstallerUi
    {
        internal static int Run(Options options, string[] args)
        {
            Application.SetUnhandledExceptionMode(UnhandledExceptionMode.CatchException);
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            StartupReport.Write("ui-framework", "WinForms; WPF-independent");
            StartupReport.Write("render-mode", "NativeControls");
            string render = Common.Argument(args, "/render-test");
            bool smoke = Common.Has(args, "/ui-smoke"), installSmoke = Common.Has(args, "/ui-install-smoke");
            if (smoke || installSmoke || !String.IsNullOrEmpty(render))
            {
                if (!StartupReport.IsIsolatedTest(args)) throw new InvalidOperationException("界面测试需要隔离临时目录与静默模式。");
                Common.ValidateTarget(options.Directory, options.TestRoot);
                if (render != null && !Common.Within(options.TestRoot, render)) throw new InvalidOperationException("渲染测试必须使用隔离临时目录。");
            }
            int exitCode = 0;
            using (SetupForm form = new SetupForm(options, installSmoke))
            {
                ThreadExceptionEventHandler failure = delegate(object sender, ThreadExceptionEventArgs eventArgs)
                {
                    exitCode = StartupReport.Fail(eventArgs.Exception, args, "ui-thread-error");
                    form.AbortAfterFailure();
                };
                Application.ThreadException += failure;
                try
                {
                    if (render != null)
                    {
                        form.StartPosition = FormStartPosition.Manual;
                        form.Location = new Point(-32000, -32000);
                        form.ShowInTaskbar = false;
                        form.Show();
                        form.PerformLayout();
                        using (Bitmap image = new Bitmap(form.Width, form.Height))
                        {
                            form.DrawToBitmap(image, new Rectangle(Point.Empty, image.Size));
                            image.Save(render, System.Drawing.Imaging.ImageFormat.Png);
                        }
                        AssertNoWpf();
                        return 0;
                    }
                    if (smoke || installSmoke)
                    {
                        form.ShowInTaskbar = false; form.WindowState = FormWindowState.Minimized;
                        form.Shown += delegate
                        {
                            form.BeginInvoke(new Action(delegate
                            {
                                form.ProbeKeyboardAndAccessibility();
                                AssertNoWpf();
                                if (Environment.GetEnvironmentVariable("FLUENT_INSTALLER_TEST_FAIL_STARTUP") == "dispatcher") throw new InvalidOperationException("Installer UI thread failure fixture");
                                if (installSmoke) form.StartInstallProbe(); else form.Close();
                            }));
                        };
                    }
                    Application.Run(form);
                    if (smoke || installSmoke) AssertNoWpf();
                    return exitCode;
                }
                finally { Application.ThreadException -= failure; }
            }
        }
        private static void AssertNoWpf()
        {
            string[] loaded = AppDomain.CurrentDomain.GetAssemblies().Select(assembly => assembly.GetName().Name).ToArray();
            string[] wpf = loaded.Where(name => name == "PresentationCore" || name == "PresentationFramework" || name == "WindowsBase").ToArray();
            StartupReport.Write("ui-dependencies", "WPF-loaded=" + wpf.Length);
            if (wpf.Length != 0) throw new InvalidOperationException("安装界面意外加载了 WPF 组件：" + String.Join(",", wpf));
        }
    }

    internal sealed class SetupForm : Form
    {
        private readonly Options options;
        private readonly TextBox folder;
        private readonly CheckBox desktop, menu, launch;
        private readonly ProgressBar progress;
        private readonly Label status;
        private readonly Button install, close, browse;
        private CancellationTokenSource cancellation = new CancellationTokenSource();
        private Installation installation;
        private bool busy, closeAfterWork, firstPaint;
        private readonly bool installSmoke;
        private Icon ownedIcon;

        private static Color ColorValue(string value) { return ColorTranslator.FromHtml(value); }
        private static Label TextLabel(string value, float size, Color color)
        {
            return new Label { Text = value, AutoSize = true, MaximumSize = new Size(620, 0), ForeColor = color,
                Font = new Font("Segoe UI", size, FontStyle.Regular, GraphicsUnit.Point), Margin = new Padding(0, 0, 0, 10), UseMnemonic = false };
        }
        private static Button MakeButton(string text, bool accent)
        {
            Button button = new Button { Text = text, AccessibleName = text, AutoSize = true, MinimumSize = new Size(96, 42),
                FlatStyle = FlatStyle.Flat, BackColor = ColorValue(accent ? "#D5FF25" : "#30373E"), ForeColor = ColorValue(accent ? "#131710" : "#E7EBEF"),
                Padding = new Padding(12, 5, 12, 5), UseVisualStyleBackColor = false, Cursor = Cursors.Hand, Margin = new Padding(8, 0, 0, 0) };
            button.FlatAppearance.BorderColor = ColorValue(accent ? "#D5FF25" : "#44515B");
            return button;
        }
        internal SetupForm(Options options, bool installSmoke)
        {
            this.options = options; this.installSmoke = installSmoke;
            Text = "安装 " + Common.Product; AccessibleName = Text;
            ClientSize = new Size(700, 590); MinimumSize = new Size(660, 610);
            StartPosition = FormStartPosition.CenterScreen; MaximizeBox = false;
            BackColor = ColorValue("#171C21"); ForeColor = ColorValue("#F1F4F6"); Font = new Font("Segoe UI", 10, FontStyle.Regular, GraphicsUnit.Point);
            AutoScaleMode = AutoScaleMode.Font; Padding = new Padding(28); AutoScroll = true;
            try
            {
                using (Stream stream = Assembly.GetExecutingAssembly().GetManifestResourceStream("FluentStudioInstaller.Icon"))
                    if (stream != null) using (Icon source = new Icon(stream)) { ownedIcon = (Icon)source.Clone(); Icon = ownedIcon; }
            }
            catch (Exception error) { StartupReport.Write("window-icon-fallback", error.Message); }
            TableLayoutPanel root = new TableLayoutPanel { Dock = DockStyle.Fill, ColumnCount = 1, RowCount = 4, BackColor = BackColor, Padding = Padding.Empty };
            root.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
            root.RowStyles.Add(new RowStyle(SizeType.AutoSize)); root.RowStyles.Add(new RowStyle(SizeType.Percent, 100));
            root.RowStyles.Add(new RowStyle(SizeType.AutoSize)); root.RowStyles.Add(new RowStyle(SizeType.AutoSize));
            FlowLayoutPanel header = new FlowLayoutPanel { AutoSize = true, Dock = DockStyle.Fill, FlowDirection = FlowDirection.TopDown, WrapContents = false, Margin = new Padding(0, 0, 0, 16) };
            header.Controls.Add(TextLabel(Common.Product.ToUpperInvariant() + "  /  " + Common.Version + Common.VersionSuffix, 12, ColorValue("#D5FF25")));
            header.Controls.Add(TextLabel("为下一场转播做好准备", 22, ForeColor));
            header.Controls.Add(TextLabel("安装到当前用户，无需管理员权限。账号与赛事配置将保留。", 10, ColorValue("#A8B3BC")));
            root.Controls.Add(header, 0, 0);
            TableLayoutPanel body = new TableLayoutPanel { Dock = DockStyle.Fill, ColumnCount = 1, RowCount = 5, BackColor = ColorValue("#222930"), Padding = new Padding(18), Margin = Padding.Empty };
            body.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
            body.RowStyles.Add(new RowStyle(SizeType.AutoSize)); body.RowStyles.Add(new RowStyle(SizeType.Absolute, 54));
            body.RowStyles.Add(new RowStyle(SizeType.AutoSize)); body.RowStyles.Add(new RowStyle(SizeType.AutoSize)); body.RowStyles.Add(new RowStyle(SizeType.AutoSize));
            body.Controls.Add(TextLabel("安装位置", 10, ForeColor), 0, 0);
            TableLayoutPanel folderRow = new TableLayoutPanel { Dock = DockStyle.Fill, ColumnCount = 2, RowCount = 1, Margin = Padding.Empty };
            folderRow.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100)); folderRow.ColumnStyles.Add(new ColumnStyle(SizeType.AutoSize));
            folder = new TextBox { Text = options.Directory, AccessibleName = "安装位置", Dock = DockStyle.Fill, BackColor = ColorValue("#171D22"), ForeColor = ForeColor, BorderStyle = BorderStyle.FixedSingle, TabIndex = 0, Margin = new Padding(0, 8, 4, 0) };
            browse = MakeButton("浏览…", false); browse.TabIndex = 1; folderRow.Controls.Add(folder, 0, 0); folderRow.Controls.Add(browse, 1, 0); body.Controls.Add(folderRow, 0, 1);
            desktop = new CheckBox { Text = "创建桌面快捷方式", AccessibleName = "创建桌面快捷方式", Checked = options.Desktop, AutoSize = true, TabIndex = 2, Margin = new Padding(0, 8, 0, 4) };
            menu = new CheckBox { Text = "添加到开始菜单", AccessibleName = "添加到开始菜单", Checked = options.StartMenu, AutoSize = true, TabIndex = 3, Margin = new Padding(0, 8, 0, 4) };
            launch = new CheckBox { Text = "完成后启动 " + Common.Product, AccessibleName = "完成后启动程序", Checked = options.Launch, AutoSize = true, TabIndex = 4, Margin = new Padding(0, 8, 0, 4) };
            body.Controls.Add(desktop, 0, 2); body.Controls.Add(menu, 0, 3); body.Controls.Add(launch, 0, 4); root.Controls.Add(body, 0, 1);
            TableLayoutPanel footer = new TableLayoutPanel { Dock = DockStyle.Fill, AutoSize = true, ColumnCount = 1, RowCount = 2, Margin = new Padding(0, 16, 0, 18) };
            status = TextLabel("离线安装包已就绪", 10, ColorValue("#A8B3BC")); status.AccessibleName = "安装状态"; status.Dock = DockStyle.Fill;
            progress = new ProgressBar { Minimum = 0, Maximum = 100, Height = 12, Dock = DockStyle.Fill, AccessibleName = "安装进度", Margin = Padding.Empty };
            footer.Controls.Add(status, 0, 0); footer.Controls.Add(progress, 0, 1); root.Controls.Add(footer, 0, 2);
            FlowLayoutPanel actions = new FlowLayoutPanel { AutoSize = true, Dock = DockStyle.Fill, FlowDirection = FlowDirection.RightToLeft, Margin = Padding.Empty, WrapContents = false };
            install = MakeButton("开始安装", true); install.TabIndex = 6; close = MakeButton("取消", false); close.TabIndex = 5;
            actions.Controls.Add(install); actions.Controls.Add(close); root.Controls.Add(actions, 0, 3); Controls.Add(root); AcceptButton = install;
            browse.Click += delegate
            {
                try { string selected = FolderPicker.Pick(Handle, folder.Text); if (selected != null) folder.Text = selected; }
                catch (Exception error)
                {
                    StartupReport.Write("folder-picker-fallback", error.Message);
                    using (FolderBrowserDialog dialog = new FolderBrowserDialog { Description = "选择 " + Common.Product + " 安装文件夹", SelectedPath = folder.Text, ShowNewFolderButton = true })
                        if (dialog.ShowDialog(this) == DialogResult.OK) folder.Text = dialog.SelectedPath;
                }
            };
            close.Click += delegate { if (busy) { cancellation.Cancel(); status.Text = "正在取消安装…"; } else Close(); };
            install.Click += async delegate { await InstallAsync(); };
            FormClosing += delegate(object sender, FormClosingEventArgs eventArgs) { if (busy) { eventArgs.Cancel = true; cancellation.Cancel(); status.Text = "正在取消安装…"; } };
            Shown += delegate { StartupReport.Write("ui-loaded", "native-window-shown"); };
        }
        protected override void OnHandleCreated(EventArgs eventArgs) { base.OnHandleCreated(eventArgs); StartupReport.Write("window-handle-created", "native-window"); }
        protected override bool ShowWithoutActivation { get { return options.Silent && options.TestRoot != null; } }
        protected override void OnPaint(PaintEventArgs eventArgs) { base.OnPaint(eventArgs); if (!firstPaint) { firstPaint = true; StartupReport.Write("ui-content-rendered", "native-paint"); } }
        internal void AbortAfterFailure() { closeAfterWork = true; cancellation.Cancel(); if (!busy) Close(); }
        internal void StartInstallProbe() { install.PerformClick(); }
        internal void ProbeKeyboardAndAccessibility()
        {
            foreach (Control control in new Control[] { folder, browse, desktop, menu, launch, install, close })
            {
                control.Select();
                AccessibleObject accessible = control.AccessibilityObject;
                if (accessible == null || String.IsNullOrEmpty(accessible.Name)) throw new InvalidOperationException("安装控件缺少辅助功能名称。");
            }
            StartupReport.Write("accessibility-probe", "native-controls-ready");
        }
        private async Task InstallAsync()
        {
            if (busy) return;
            if (installation != null)
            {
                try { if (launch.Checked) Engine.Launch(installation); Close(); }
                catch (Exception error) { StartupReport.Write("launch-error", error.ToString()); status.Text = error.Message; }
                return;
            }
            options.Directory = folder.Text; options.Desktop = desktop.Checked; options.StartMenu = menu.Checked; options.Launch = false;
            busy = true; install.Enabled = folder.Enabled = browse.Enabled = desktop.Enabled = menu.Enabled = false;
            StartupReport.Write("install-start", "user-confirmed");
            try
            {
                installation = await Task.Run(() => Engine.Install(options, (value, message) => Invoke(new Action(delegate { progress.Value = (int)Math.Max(0, Math.Min(100, value)); status.Text = message; })), cancellation.Token));
                StartupReport.Write("install-complete", "success");
                status.Text = Common.Product + " 已安装，可以开始使用。"; install.Text = "完成"; close.Text = "关闭"; install.Enabled = true;
                if (installSmoke) closeAfterWork = true;
            }
            catch (OperationCanceledException) { StartupReport.Write("install-cancelled", "original-installation-preserved"); status.Text = "已取消，原有程序保持完整。"; close.Text = "关闭"; }
            catch (Exception error) { StartupReport.Write("install-error", error.ToString()); status.Text = error.Message; close.Text = "关闭"; if (installSmoke) throw; }
            finally
            {
                busy = false;
                if (installation == null) { install.Enabled = folder.Enabled = browse.Enabled = desktop.Enabled = menu.Enabled = true; install.Text = "重试安装"; cancellation.Dispose(); cancellation = new CancellationTokenSource(); }
                if (closeAfterWork) Close();
            }
        }
        protected override void Dispose(bool disposing) { if (disposing) { cancellation.Dispose(); if (ownedIcon != null) ownedIcon.Dispose(); } base.Dispose(disposing); }
    }
}
#endif
