// Glow Link relay: a tiny WebSocket hub on 127.0.0.1.
// The Spicetify extension connects as "spicetify" and sends now-playing data;
// wallpapers connect as "wallpaper" and receive it. New clients get the latest
// cached messages right away. Written in C# 5 so Windows PowerShell 5.1 can
// compile it with Add-Type (no install needed).
using System;
using System.Collections.Generic;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;

public static class GlowLinkRelay
{
    class Client
    {
        public int Id;
        public TcpClient Tcp;
        public Stream S;
        public readonly object WriteLock = new object();
        public string Role = "unknown";
        public volatile bool Alive = true;
        // Outgoing frames wait here; a writer thread per client sends them, so one client that
        // stops reading (paused or frozen page) can never hold up the others.
        public readonly Queue<byte[]> Outbox = new Queue<byte[]>();
        public long OutboxBytes = 0;
        public readonly AutoResetEvent Wake = new AutoResetEvent(false);
    }
    const long MaxOutboxBytes = 8 * 1024 * 1024;   // more than this unsent: the client is stuck, drop it

    static readonly List<Client> clients = new List<Client>();
    static readonly object clientsLock = new object();
    // last message of each type from Spicetify (state, lyrics, queue), replayed to new clients
    static readonly Dictionary<string, string> cache = new Dictionary<string, string>();
    static int nextId = 1;
    static bool anyOrigin = false;
    static string logPath = null;
    static readonly object logLock = new object();
    static readonly Regex typeRx = new Regex("\"type\"\\s*:\\s*\"([A-Za-z0-9_]+)\"");
    static readonly Regex roleRx = new Regex("\"role\"\\s*:\\s*\"([A-Za-z0-9_]+)\"");
    const int MaxMessage = 4 * 1024 * 1024;

    public static void Log(string msg)
    {
        string line = DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss") + "  " + msg;
        Console.WriteLine(line);
        if (logPath == null) return;
        lock (logLock)
        {
            try
            {
                FileInfo fi = new FileInfo(logPath);
                if (fi.Exists && fi.Length > 256 * 1024) File.WriteAllText(logPath, "");
                File.AppendAllText(logPath, line + Environment.NewLine);
            }
            catch { }
        }
    }

    public static void Run(int port, bool allowAnyOrigin, string logFile)
    {
        anyOrigin = allowAnyOrigin;
        logPath = string.IsNullOrEmpty(logFile) ? null : logFile;
        TcpListener listener = new TcpListener(IPAddress.Loopback, port);
        listener.Start();
        Log("Glow Link relay listening on ws://127.0.0.1:" + port);
        while (true)
        {
            TcpClient tcp = listener.AcceptTcpClient();
            Thread t = new Thread(Handle);
            t.IsBackground = true;
            t.Start(tcp);
        }
    }

    static bool OriginAllowed(string origin)
    {
        if (anyOrigin || origin == null) return true;   // non-browser clients send no Origin
        string o = origin.Trim().ToLowerInvariant();
        if (o == "" || o == "null" || o.StartsWith("file://")) return true;           // Wallpaper Engine, local files
        if (o.EndsWith(".spotify.com") && o.StartsWith("https://")) return true;      // Spotify desktop (xpui)
        if (o.StartsWith("http://localhost") || o.StartsWith("http://127.0.0.1")) return true;
        return false;   // an ordinary website must not be able to read what you're playing
    }

    static void Handle(object o)
    {
        TcpClient tcp = (TcpClient)o;
        Client c = new Client();
        c.Tcp = tcp;
        try
        {
            tcp.NoDelay = true;
            tcp.SendTimeout = 3000;   // a client that stops reading (paused or crashed page) must not stall everyone else
            c.S = tcp.GetStream();
            Dictionary<string, string> headers;
            string requestLine;
            if (!ReadHeaders(c.S, out requestLine, out headers)) { tcp.Close(); return; }

            string origin; headers.TryGetValue("origin", out origin);
            string key; headers.TryGetValue("sec-websocket-key", out key);
            string upgrade; headers.TryGetValue("upgrade", out upgrade);

            if (!OriginAllowed(origin))
            {
                Log("Refused connection from origin " + origin);
                WriteHttp(c.S, "403 Forbidden", "text/plain", "Origin not allowed");
                tcp.Close(); return;
            }

            if (key == null || upgrade == null || upgrade.ToLowerInvariant() != "websocket")
            {
                // Plain HTTP: a small status page, handy for checking the relay from a browser.
                WriteHttp(c.S, "200 OK", "application/json", StatusJson());
                tcp.Close(); return;
            }

            string accept;
            using (SHA1 sha = SHA1.Create())
                accept = Convert.ToBase64String(sha.ComputeHash(Encoding.ASCII.GetBytes(key.Trim() + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11")));
            byte[] resp = Encoding.ASCII.GetBytes(
                "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: " + accept + "\r\n\r\n");
            c.S.Write(resp, 0, resp.Length);

            lock (clientsLock) { c.Id = nextId++; clients.Add(c); }
            Thread writer = new Thread(WriterLoop);
            writer.IsBackground = true;
            writer.Start(c);
            Log("Client " + c.Id + " connected (origin " + (origin ?? "none") + ")");

            // Replay the latest state so a wallpaper that starts late is up to date at once.
            List<string> replay = new List<string>();
            lock (clientsLock)
            {
                replay.Add(SourceMessage());
                foreach (string k in new[] { "state", "lyrics", "queue" })
                {
                    string m; if (cache.TryGetValue(k, out m)) replay.Add(m);
                }
            }
            foreach (string m in replay) Send(c, m);

            ReadLoop(c);
        }
        catch (Exception ex)
        {
            if (!(ex is IOException) && !(ex is ObjectDisposedException)) Log("Client error: " + ex.Message);
        }
        finally
        {
            Drop(c);
        }
    }

    static void WriterLoop(object o)
    {
        Client c = (Client)o;
        try
        {
            while (c.Alive)
            {
                byte[] next = null;
                lock (c.Outbox)
                {
                    if (c.Outbox.Count > 0) { next = c.Outbox.Dequeue(); c.OutboxBytes -= next.Length; }
                }
                if (next == null) { c.Wake.WaitOne(1000); continue; }
                c.S.Write(next, 0, next.Length);
            }
        }
        catch { }
        Kill(c);
    }

    static void Kill(Client c)
    {
        c.Alive = false;
        c.Wake.Set();
        try { c.Tcp.Close(); } catch { }   // also ends that client's read loop, which removes it
    }

    static void Drop(Client c)
    {
        bool wasSpicetify = false, removed;
        lock (clientsLock)
        {
            removed = clients.Remove(c);
            c.Alive = false;
            if (removed && c.Role == "spicetify")
            {
                wasSpicetify = true;
                foreach (Client o in clients) if (o.Role == "spicetify") wasSpicetify = false;
                if (wasSpicetify) cache.Clear();   // Spotify closed: let wallpapers fall back
            }
        }
        try { c.Tcp.Close(); } catch { }
        if (removed) Log("Client " + c.Id + " (" + c.Role + ") disconnected");
        if (wasSpicetify) Broadcast(null, SourceMessage(), false);
    }

    static string SourceMessage()
    {
        int n = 0;
        lock (clientsLock) foreach (Client o in clients) if (o.Role == "spicetify") n++;
        return "{\"type\":\"source\",\"spicetify\":" + (n > 0 ? "true" : "false") + "}";
    }

    static void ReadLoop(Client c)
    {
        MemoryStream partial = null;
        int partialOp = 0;
        while (c.Alive)
        {
            int b0 = c.S.ReadByte(); if (b0 < 0) return;
            int b1 = c.S.ReadByte(); if (b1 < 0) return;
            bool fin = (b0 & 0x80) != 0;
            int op = b0 & 0x0F;
            bool masked = (b1 & 0x80) != 0;
            long len = b1 & 0x7F;
            if (len == 126) { byte[] l = ReadExact(c.S, 2); len = (l[0] << 8) | l[1]; }
            else if (len == 127) { byte[] l = ReadExact(c.S, 8); len = 0; for (int i = 0; i < 8; i++) len = (len << 8) | l[i]; }
            if (len > MaxMessage) { Log("Message too large, closing client " + c.Id); return; }
            byte[] mask = masked ? ReadExact(c.S, 4) : null;
            byte[] data = ReadExact(c.S, (int)len);
            if (masked) for (int i = 0; i < data.Length; i++) data[i] ^= mask[i & 3];

            if (op == 0x8) { SendFrame(c, 0x8, new byte[0]); return; }             // close
            if (op == 0x9) { SendFrame(c, 0xA, data); continue; }                   // ping -> pong
            if (op == 0xA) continue;                                                // pong
            if (op == 0x1 || op == 0x2)
            {
                if (fin) { if (op == 0x1) OnMessage(c, Encoding.UTF8.GetString(data)); continue; }
                partial = new MemoryStream(); partial.Write(data, 0, data.Length); partialOp = op; continue;
            }
            if (op == 0x0 && partial != null)
            {
                partial.Write(data, 0, data.Length);
                if (partial.Length > MaxMessage) return;
                if (fin)
                {
                    if (partialOp == 0x1) OnMessage(c, Encoding.UTF8.GetString(partial.ToArray()));
                    partial = null;
                }
            }
        }
    }

    static void OnMessage(Client c, string msg)
    {
        Match tm = typeRx.Match(msg);
        string type = tm.Success ? tm.Groups[1].Value : "";
        if (type == "hello")
        {
            Match rm = roleRx.Match(msg);
            c.Role = rm.Success ? rm.Groups[1].Value : "unknown";
            Log("Client " + c.Id + " is " + c.Role);
            if (c.Role == "spicetify") Broadcast(c, SourceMessage(), false);
            return;
        }
        if (type == "ping") { Send(c, "{\"type\":\"pong\"}"); return; }

        if (c.Role == "spicetify")
        {
            if (type == "state" || type == "lyrics" || type == "queue")
                lock (clientsLock) cache[type] = msg;
            Broadcast(c, msg, false);           // to wallpapers and any other listeners
        }
        else
        {
            Broadcast(c, msg, true);            // e.g. a command from a wallpaper: only to Spicetify
        }
    }

    static void Broadcast(Client from, string msg, bool onlySpicetify)
    {
        List<Client> targets;
        lock (clientsLock) targets = new List<Client>(clients);
        foreach (Client t in targets)
        {
            if (t == from) continue;
            if (onlySpicetify && t.Role != "spicetify") continue;
            if (!onlySpicetify && t.Role == "spicetify" && from != null && from.Role == "spicetify") continue;
            Send(t, msg);
        }
    }

    static void Send(Client c, string msg) { SendFrame(c, 0x1, Encoding.UTF8.GetBytes(msg)); }

    static void SendFrame(Client c, int op, byte[] payload)
    {
        try
        {
            MemoryStream f = new MemoryStream();
            f.WriteByte((byte)(0x80 | op));
            if (payload.Length < 126) f.WriteByte((byte)payload.Length);
            else if (payload.Length <= 0xFFFF) { f.WriteByte(126); f.WriteByte((byte)(payload.Length >> 8)); f.WriteByte((byte)payload.Length); }
            else { f.WriteByte(127); for (int i = 7; i >= 0; i--) f.WriteByte((byte)(((long)payload.Length >> (8 * i)) & 0xFF)); }
            f.Write(payload, 0, payload.Length);
            byte[] bytes = f.ToArray();
            if (!c.Alive) return;
            bool stuck = false;
            lock (c.Outbox)
            {
                if (c.OutboxBytes + bytes.Length > MaxOutboxBytes) stuck = true;
                else { c.Outbox.Enqueue(bytes); c.OutboxBytes += bytes.Length; }
            }
            if (stuck) { Log("Client " + c.Id + " stopped reading; dropping it"); Kill(c); return; }
            c.Wake.Set();
        }
        catch
        {
            Kill(c);
        }
    }

    static byte[] ReadExact(Stream s, int n)
    {
        byte[] buf = new byte[n];
        int off = 0;
        while (off < n)
        {
            int r = s.Read(buf, off, n - off);
            if (r <= 0) throw new IOException("closed");
            off += r;
        }
        return buf;
    }

    static bool ReadHeaders(Stream s, out string requestLine, out Dictionary<string, string> headers)
    {
        headers = new Dictionary<string, string>();
        requestLine = null;
        StringBuilder sb = new StringBuilder();
        int matched = 0;
        while (sb.Length < 16384)
        {
            int b = s.ReadByte();
            if (b < 0) return false;
            sb.Append((char)b);
            if ((matched == 0 || matched == 2) && b == '\r') matched++;
            else if ((matched == 1 || matched == 3) && b == '\n') matched++;
            else matched = (b == '\r') ? 1 : 0;
            if (matched == 4) break;
        }
        if (matched != 4) return false;
        string[] lines = sb.ToString().Split(new[] { "\r\n" }, StringSplitOptions.None);
        requestLine = lines[0];
        for (int i = 1; i < lines.Length; i++)
        {
            int idx = lines[i].IndexOf(':');
            if (idx > 0) headers[lines[i].Substring(0, idx).Trim().ToLowerInvariant()] = lines[i].Substring(idx + 1).Trim();
        }
        return true;
    }

    static void WriteHttp(Stream s, string status, string type, string body)
    {
        byte[] b = Encoding.UTF8.GetBytes(body);
        byte[] h = Encoding.ASCII.GetBytes("HTTP/1.1 " + status + "\r\nContent-Type: " + type + "; charset=utf-8\r\nContent-Length: " + b.Length + "\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n");
        s.Write(h, 0, h.Length);
        s.Write(b, 0, b.Length);
    }

    static string StatusJson()
    {
        int sp = 0, other = 0;
        bool hasState, hasLyrics;
        lock (clientsLock)
        {
            foreach (Client o in clients) { if (o.Role == "spicetify") sp++; else other++; }
            hasState = cache.ContainsKey("state");
            hasLyrics = cache.ContainsKey("lyrics");
        }
        return "{\"app\":\"Glow Link relay\",\"running\":true,\"spotifyConnected\":" + (sp > 0 ? "true" : "false") +
               ",\"otherClients\":" + other + ",\"hasNowPlaying\":" + (hasState ? "true" : "false") +
               ",\"hasLyrics\":" + (hasLyrics ? "true" : "false") + "}";
    }
}
