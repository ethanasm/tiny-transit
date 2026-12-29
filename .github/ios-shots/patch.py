import sys
root, robust = sys.argv[1], len(sys.argv) > 2
def sub(name, pairs):
    p = f"{root}/ios/TinyTransit/{name}"
    s = open(p).read()
    for a, b in pairs:
        assert s.count(a) == 1, (name, a, s.count(a))
        s = s.replace(a, b)
    open(p, "w").write(s)
view = [("    guard let scene = model.scene else { return }\n    if k.docked {",
         '    NSLog("SHOTLOG insets top %.0f sheet %.0f scene %d", k.top, k.sheetTop, model.scene == nil ? 0 : 1)\n'
         "    guard let scene = model.scene else { return }\n    if k.docked {")]
if robust:
    line = "      .onChange(of: model.scene == nil) { _, _ in pushInsets(key) }\n"
    view.append((line, line + "      .task(id: key) { pushInsets(key) }\n"))
sub("UI/ContentView.swift", view)
sub("App/CityJourney.swift", [
    ("didFailWithError error: Error) {\n", 'didFailWithError error: Error) {\n    NSLog("SHOTLOG location failed %@", "\\(error)")\n'),
    ("didUpdateLocations locations: [CLLocation]) {\n", 'didUpdateLocations locations: [CLLocation]) {\n    NSLog("SHOTLOG location %d", locations.count)\n'),
])
