using System;
using System.IO;
using System.IO.Compression;
using System.Collections.Generic;
using System.Diagnostics;
using System.Security.Cryptography;
using System.Threading;

// Runs from Data/Updates so Windows can replace the bundled helper too.
class PortableUpdate {
    const string Launcher = "SpaceLauncher.exe";
    static string work = AppDomain.CurrentDomain.BaseDirectory;
    static string root = Path.GetFullPath(Path.Combine(work, "..", ".."));
    static string archive = Path.Combine(work, "update.zip");
    static string stage = Path.Combine(work, "stage");
    static string backup = Path.Combine(work, "backup");
    static string exe = Path.Combine(root, Launcher);
    static string failure = Path.Combine(work, "failed.txt");

    static void Check(bool ok) {
        if (!ok) throw new InvalidDataException("Invalid portable update");
    }
    static void Prepare(string digest, string version) {
        Check(File.Exists(Path.Combine(root,"portable.flag")) && File.Exists(exe));
        Check(!Directory.Exists(backup));
        if (Directory.Exists(stage)) Directory.Delete(stage, true);
        Directory.CreateDirectory(stage);
        using (var stream = File.OpenRead(archive)) {
            using (var sha = SHA256.Create())
                Check(BitConverter.ToString(sha.ComputeHash(stream)).Replace("-", "").ToLowerInvariant() == digest);
            stream.Position = 0;
            using (var zip = new ZipArchive(stream, ZipArchiveMode.Read)) {
                foreach (var entry in zip.Entries) {
                    var name = entry.FullName.Replace('/', '\\').TrimEnd('\\');
                    var parts = name.Split('\\');
                    Check(parts.Length > 0 && !parts[0].Equals("Data", StringComparison.OrdinalIgnoreCase));
                    foreach (var part in parts)
                        Check(part.Length > 0 && part.TrimEnd(' ', '.') == part && part.IndexOfAny(Path.GetInvalidFileNameChars()) < 0);
                    var dest = Path.Combine(stage,name);
                    if (entry.Name.Length == 0) continue;
                    Directory.CreateDirectory(Path.GetDirectoryName(dest));
                    using (var input = entry.Open())
                    using (var output = new FileStream(dest, FileMode.CreateNew)) input.CopyTo(output);
                }
            }
        }
        foreach (var name in new[]{Launcher,"portable.flag",@"resources\app.asar",@"resources\PortableUpdate.exe"})
            Check(File.Exists(Path.Combine(stage,name)));
        var info = FileVersionInfo.GetVersionInfo(Path.Combine(stage,Launcher));
        Check(info.ProductMajorPart+"."+info.ProductMinorPart+"."+info.ProductBuildPart == version);
    }
    static void Move(string from, string to) {
        for (int i=0;;i++) {
            try { File.Move(from,to); return; }
            catch (IOException) { if (i>=15) throw; Thread.Sleep(200); }
            catch (UnauthorizedAccessException) { if (i>=15) throw; Thread.Sleep(200); }
        }
    }
    static void Launch() {
        Process.Start(new ProcessStartInfo(exe) {WorkingDirectory=root, UseShellExecute=false});
    }
    static void Apply() {
        var changed = new Stack<string>();
        Directory.CreateDirectory(backup);
        try {
            foreach (var source in Directory.GetFiles(stage,"*",SearchOption.AllDirectories)) {
                var name = source.Substring(stage.Length+1);
                var dest = Path.Combine(root,name);
                var old = Path.Combine(backup,name);
                Directory.CreateDirectory(Path.GetDirectoryName(dest));
                if (File.Exists(dest)) {
                    Directory.CreateDirectory(Path.GetDirectoryName(old));
                    Move(dest,old);
                }
                changed.Push(name);
                Move(source,dest);
            }
            Launch();
        } catch {
            while (changed.Count>0) {
                var name = changed.Pop();
                var dest = Path.Combine(root,name);
                var old = Path.Combine(backup,name);
                if (File.Exists(dest)) Move(dest,Path.Combine(stage,name));
                if (File.Exists(old)) Move(old,dest);
            }
            Directory.Delete(backup,true);
            throw;
        }
        // The new process is running. Cleanup errors must never start it twice.
        try {
            Directory.Delete(backup,true);
            Directory.Delete(stage,true);
            File.Delete(archive);
        } catch (IOException) {} catch (UnauthorizedAccessException) {}
    }
    static int Main(string[] args) {
        bool closed = false;
        try {
            using (var parent = Process.GetProcessById(int.Parse(args[0]))) {
                Prepare(args[1],args[2]);
                if (parent.HasExited) return 1;
                var marker = Path.Combine(work, "ready-" + parent.Id);
                File.WriteAllText(marker, args[2]);
                parent.WaitForExit();
                closed = true;
                File.Delete(marker);
            }
            Apply();
            return 0;
        } catch (Exception e) {
            File.WriteAllText(failure,e.ToString());
            if (closed && !Directory.Exists(backup) && File.Exists(exe)) Launch();
            return 1;
        }
    }
}
