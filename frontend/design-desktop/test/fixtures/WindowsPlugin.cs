// Local protocol fixture compiled in a private test directory by the .NET Framework compiler.
using System;
using System.Collections;
using System.Diagnostics;
using System.IO;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using Map = System.Collections.Generic.Dictionary<string, object>;

class WindowsPlugin
{
    static readonly JavaScriptSerializer Json = new JavaScriptSerializer();

    static string Field(Map obj, string key)
    {
        return obj.ContainsKey(key) ? obj[key] as string : null;
    }

    static void Write(object value)
    {
        Console.WriteLine(Json.Serialize(value));
        Console.Out.Flush();
    }

    static void Rpc(Map input)
    {
        var results = new Map();
        var events = new ArrayList();
        foreach (Map request in (IEnumerable)input["requests"])
        {
            var id = Field(request, "id");
            Write(new { type = "host-request", id, method = request["method"], @params = request["params"] });
            while (true)
            {
                var message = Json.Deserialize<Map>(Console.ReadLine());
                if (Field(message, "type") == "host-event") { events.Add(message); continue; }
                if (Field(message, "type") != "host-response" || Field(message, "id") != id)
                    throw new InvalidDataException();
                results[id] = message;
                break;
            }
        }
        Write(new { type = "result", protocol = 2, ok = true,
            messages = new[] { new { type = "notify", text = "native v2 ok" } },
            result = new { results, events } });
    }

    static int Main(string[] args)
    {
        if (args.Length == 1 && args[0] == "wait") { Thread.Sleep(30000); return 0; }
        Console.InputEncoding = Console.OutputEncoding = new UTF8Encoding(false);
        var request = Json.Deserialize<Map>(Console.ReadLine());
        var input = request["input"] as Map ?? new Map();
        if ((int)request["protocol"] == 2) { Rpc(input); return 0; }
        var mode = Field(input, "mode");
        switch (mode)
        {
            case "slow": Thread.Sleep(5000); break;
            case "tree":
                var parent = Process.GetCurrentProcess();
                var start = new ProcessStartInfo(parent.MainModule.FileName, "wait");
                start.UseShellExecute = false;
                start.CreateNoWindow = true;
                using (var child = Process.Start(start))
                {
                    File.WriteAllText(Field(input, "pidFile"), Json.Serialize(new { parent = parent.Id, child = child.Id }));
                    child.WaitForExit();
                }
                return 0;
            case "hold":
                File.WriteAllText(Field(input, "pidFile"), Process.GetCurrentProcess().Id.ToString());
                Thread.Sleep(30000);
                return 0;
            case "bad": Console.Write("not json"); return 0;
            case "huge": Console.Write(new string('x', 2000)); return 0;
            case "exit": return 2;
        }
        var messages = new ArrayList();
        var command = Field(input, "command");
        var plugin = (Map)request["plugin"];
        if (mode == "bad-permission")
        {
            Write(new { protocol = 1, ok = true, messages = new[] { new { type = "write-file", text = "no" } } });
            return 0;
        }
        if (mode == "notify" || command == "notify")
            messages.Add(new { type = "notify", text = "native:" + plugin["id"] + ":" + (command ?? "run") });
        Write(new { protocol = 1, ok = true, messages, result = new {
            echo = input, plugin, host = request["host"], env = Environment.GetEnvironmentVariable("FUTUREOX_NATIVE_PLUGIN_ID")
        } });
        return 0;
    }
}
