using System;
using System.Drawing;
using System.IO;
using System.Runtime.InteropServices;
using System.Windows.Forms;

// A separate native window supplies visible pixels to the packaged screenshot helper.
sealed class RoundWindow : Form {
    [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
    [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr hwnd);
    readonly Bitmap titles;
    readonly Timer timer = new Timer();
    readonly string phaseFile;
    string phase = "first";

    RoundWindow(string image, string control) {
        titles = new Bitmap(image);
        phaseFile = control;
        Text = "Hex Round Recovery Fixture";
        FormBorderStyle = FormBorderStyle.None;
        StartPosition = FormStartPosition.Manual;
        Rectangle screen = Screen.PrimaryScreen.Bounds;
        Location = screen.Location;
        ClientSize = new Size(Math.Min(2560, screen.Width), Math.Min(1440, screen.Height));
        DoubleBuffered = true;
        Shown += delegate {
            Activate();
            SetForegroundWindow(Handle);
            File.WriteAllText(phaseFile + ".ready", ClientSize.Width + "x" + ClientSize.Height);
            timer.Start();
        };
        timer.Interval = 50;
        timer.Tick += delegate {
            string next;
            try { next = File.ReadAllText(phaseFile).Trim(); }
            catch (IOException) { return; }
            if (next == "quit") { Close(); return; }
            if (next != phase && (next == "first" || next == "gap" || next == "second")) {
                phase = next;
                Invalidate();
            }
        };
        FormClosed += delegate { timer.Dispose(); titles.Dispose(); };
    }

    protected override void OnPaint(PaintEventArgs e) {
        e.Graphics.Clear(Color.FromArgb(4, 6, 9));
        // Only the old title strip goes black in the gap. The full frame remains valid.
        e.Graphics.FillRectangle(Brushes.Gray, 10, ClientSize.Height - 20, 8, 8);
        if (phase == "gap") return;
        int row = phase == "first" ? 0 : 1;
        int y = (int)(ClientSize.Height * (row == 0 ? 0.38 : 0.67));
        for (int i = 0; i < 3; i++) {
            int x = (2 * i + 1) * ClientSize.Width / 6 - 128;
            e.Graphics.DrawImage(titles, new Rectangle(x, y, 256, 72), i * 256, row * 72, 256, 72, GraphicsUnit.Pixel);
        }
    }

    [STAThread]
    static void Main(string[] args) {
        SetProcessDPIAware();
        Application.Run(new RoundWindow(args[0], args[1]));
    }
}
