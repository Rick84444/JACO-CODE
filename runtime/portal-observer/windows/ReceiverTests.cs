using System;
using System.IO;
using System.Text;
class ReceiverTests {
  static int checks;
  static void Expect(bool result) { if (!result) throw new Exception("Test failed "+checks); checks++; }
  static bool Valid(string input) {
    var bytes=Encoding.UTF8.GetBytes(input);
    using(var s=new MemoryStream()) {
      var writer=new BinaryWriter(s); writer.Write(bytes.Length); writer.Write(bytes); s.Position=0;
      try { return Receiver.ReadObservation(s); } catch { return false; }
    }
  }
  static void Main() {
    var good="{\"type\":\"portal_observation_v1\",\"tabId\":\"1\",\"documentId\":\"91b80bc7-04fb-46d3-b9e8-73748b9bda5a\",\"url\":\"https://platform.openai.com/apps/demo\"}";
    Expect(Valid(good));
    foreach(var bad in new[]{good.Replace(".com/",".com.evil/"),good.Replace("demo","demo?key=1"),
      good.Replace("demo","../account"),good.Replace("https","http"),good.Replace("demo","demo#secret"),
      good.Replace("tabId","account"),good.Replace("portal_observation_v1","approve"),"{}",new string('x',4097)})
      Expect(!Valid(bad));
    Expect(!Receiver.CheckParent(new string[0],""));
    Expect(!Receiver.CheckParent(new[]{"chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/","--parent-window=0"},"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"));
    Console.WriteLine("passed="+checks);
  }
}