import sys
p = f"{sys.argv[1]}/ios/TinyTransit/Logic/CityRail.swift"
s = open(p).read()
a = "      centre = CGPoint(x: portrait ? 865 : 750, y: 587)\n"
assert s.count(a) == 1
s = s.replace(a, a + """      let d = UserDefaults.standard
      if d.double(forKey: "shotScale") > 0 {
        scale = d.double(forKey: "shotScale")
        centre = CGPoint(x: d.double(forKey: "shotX"), y: d.double(forKey: "shotY"))
      }
""")
open(p, "w").write(s)
