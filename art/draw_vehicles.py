"""Vector trains, drawn in code, at the map's camera: 45 degree tilt looking along the track, so we see the roof and the
end facing us. 20 units per metre across; lengths and heights are foreshortened by 0.707."""
OUT = "#20242e"; RED = "#e8432a"; BLK = "#14161b"
DEFS = """<defs>
<linearGradient id="roofG" x1="0" x2="1" y1="0" y2="0"><stop offset="0" stop-color="#a9aeb6"/><stop offset=".13" stop-color="#cdd0d5"/><stop offset=".5" stop-color="#e3e5e8"/><stop offset=".87" stop-color="#cdd0d5"/><stop offset="1" stop-color="#a9aeb6"/></linearGradient>
<linearGradient id="roofW" x1="0" x2="1" y1="0" y2="0"><stop offset="0" stop-color="#c3c9d1"/><stop offset=".14" stop-color="#e9ecef"/><stop offset=".5" stop-color="#f8f9fa"/><stop offset=".86" stop-color="#e9ecef"/><stop offset="1" stop-color="#c3c9d1"/></linearGradient>
<linearGradient id="unit" x1="0" x2="1" y1="0" y2="0"><stop offset="0" stop-color="#8b9099"/><stop offset=".2" stop-color="#b4b9c0"/><stop offset=".8" stop-color="#b4b9c0"/><stop offset="1" stop-color="#8b9099"/></linearGradient>
<linearGradient id="glass" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#7890a2"/><stop offset=".55" stop-color="#3d4f5e"/><stop offset="1" stop-color="#222c35"/></linearGradient>
<linearGradient id="faceW" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ffffff"/><stop offset="1" stop-color="#dfe3e8"/></linearGradient>
<linearGradient id="roofWv" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="#c3c9d1"/><stop offset=".16" stop-color="#e9ecef"/><stop offset=".5" stop-color="#f8f9fa"/><stop offset=".84" stop-color="#e9ecef"/><stop offset="1" stop-color="#c3c9d1"/></linearGradient>
<linearGradient id="cream" x1="0" x2="1" y1="0" y2="0"><stop offset="0" stop-color="#d6cdac"/><stop offset=".2" stop-color="#efe8cf"/><stop offset=".5" stop-color="#f7f1dc"/><stop offset=".8" stop-color="#efe8cf"/><stop offset="1" stop-color="#d6cdac"/></linearGradient>
<linearGradient id="busR" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#e2463a"/><stop offset="1" stop-color="#c62f26"/></linearGradient>
<linearGradient id="redG" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#f2553a"/><stop offset="1" stop-color="#d93a22"/></linearGradient>
</defs>"""
def svg(w, h, body): return f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {w} {h}" width="{w}" height="{h}">{DEFS}{body}</svg>'
def hvac(x, y, w, h):
    cx1, cx2, cy, r = x + w * .27, x + w * .73, y + h / 2, min(w * .21, h * .34)
    fan = lambda cx: (f'<circle cx="{cx}" cy="{cy}" r="{r}" fill="#585d66" stroke="#2c3038" stroke-width=".9"/>'
                      f'<circle cx="{cx}" cy="{cy}" r="{r*.62}" fill="none" stroke="#3a3e46" stroke-width=".7"/>'
                      f'<path d="M{cx-r} {cy}H{cx+r}M{cx} {cy-r}V{cy+r}" stroke="#3a3e46" stroke-width=".6"/><circle cx="{cx}" cy="{cy}" r="{r*.22}" fill="#a2a7af"/>')
    lou = "".join(f'<path d="M{x+3} {yy}H{x+w-3}" stroke="#7a7f88" stroke-width=".7"/>' for yy in (y + 3, y + 5.4, y + h - 5.4, y + h - 3))
    return f'<rect x="{x+1}" y="{y+1.2}" width="{w}" height="{h}" rx="2" fill="#000" opacity=".18"/><rect x="{x}" y="{y}" width="{w}" height="{h}" rx="2" fill="url(#unit)" stroke="#474c55" stroke-width="1"/>{lou}{fan(cx1)}{fan(cx2)}'
def box(x, y, w, h, fill="#a3a8b0", grille=True):
    g = "".join(f'<path d="M{x+2.5} {yy}H{x+w-2.5}" stroke="#70757e" stroke-width=".7"/>' for yy in [y + 3 + i * 3 for i in range(int((h - 5) // 3))]) if grille else ""
    return f'<rect x="{x+1}" y="{y+1.2}" width="{w}" height="{h}" rx="1.5" fill="#000" opacity=".18"/><rect x="{x}" y="{y}" width="{w}" height="{h}" rx="1.5" fill="{fill}" stroke="#474c55" stroke-width="1"/>{g}'

# ---------------- Muni Metro LRV4 (Siemens S200 SF): two sections, cab at each end ----------------
def lrv():
    b = []
    b.append(f'<rect x="3.5" y="4" width="53" height="328" rx="5" fill="url(#roofG)" stroke="{OUT}" stroke-width="1.3"/>')
    b.append('<path d="M8.2 13V322M51.8 13V322" stroke="#9aa0a8" stroke-width=".8"/>')                       # roof shroud edges
    b.append(f'<path d="M4.6 12V8.5Q4.6 5 8.5 5H51.5Q55.4 5 55.4 8.5V12Z" fill="url(#redG)"/>')              # red-orange hoop over the far cab
    b.append(hvac(12, 22, 36, 42)); b.append(box(14, 72, 32, 28))
    # pantograph on the first section, near the joint
    b.append('<rect x="17" y="131" width="26" height="19" rx="1.5" fill="#7b8089" stroke="#474c55" stroke-width="1"/>')
    b.append('<path d="M30 146V119" stroke="#3a3e46" stroke-width="2.6" stroke-linecap="round"/><path d="M30 146V119" stroke="#6b707a" stroke-width=".9"/><circle cx="30" cy="146" r="2.4" fill="#2a2d34"/>')
    b.append('<path d="M15 114.5H45M15 119.5H45" stroke="#1d2026" stroke-width="1.6" stroke-linecap="round"/><path d="M19 114.5V119.5M41 114.5V119.5M30 114.5V119.5" stroke="#1d2026" stroke-width="1"/>')
    # accordion joint between the sections
    b.append(f'<rect x="4.5" y="160" width="51" height="18" fill="#474a52" stroke="{OUT}" stroke-width="1.2"/>')
    b.append("".join(f'<path d="M5 {y}H55" stroke="#2b2d34" stroke-width="1"/>' for y in (164.5, 169, 173.5)))
    b.append(box(14, 188, 32, 26)); b.append(hvac(12, 224, 36, 42)); b.append(box(18, 276, 24, 16, "#989da6"))
    b.append('<rect x="20" y="300" width="20" height="9" rx="1.5" fill="#b9bdc4" stroke="#474c55" stroke-width=".8"/>')
    # front end facing us: red-orange hoop framing a black face
    b.append(f'<path d="M3.5 322H56.5V367Q56.5 373 51 373H9Q3.5 373 3.5 367Z" fill="url(#redG)" stroke="{OUT}" stroke-width="1.3" stroke-linejoin="round"/>')
    b.append('<path d="M4.6 322.5H55.4V330.5H4.6Z" fill="#f4664c" opacity=".55"/>')                          # top of the hoop catches the light
    b.append('<path d="M4.5 361L9 364V372.2Q4.5 372 4.5 367ZM55.5 361L51 364V372.2Q55.5 372 55.5 367Z" fill="#c9cdd2"/>')   # silver lower body corners
    b.append(f'<rect x="8.6" y="331.5" width="42.8" height="38" rx="3.2" fill="{BLK}"/>')
    b.append('<text x="30" y="336.2" font-family="Helvetica,Arial,sans-serif" font-size="3.3" font-weight="700" fill="#eceef2" text-anchor="middle">2112</text>')
    b.append('<rect x="12.5" y="337.4" width="35" height="4.8" rx=".8" fill="#241a0c"/><text x="30" y="341.2" font-family="Helvetica,Arial,sans-serif" font-size="3.3" font-weight="700" fill="#ffab1a" text-anchor="middle" letter-spacing=".25">EMBARCADERO</text>')
    b.append('<rect x="11.4" y="343.6" width="37.2" height="15" rx="2.2" fill="url(#glass)" stroke="#0b0c0f" stroke-width=".7"/>')
    b.append('<path d="M14 344.2H24.5L17.5 358H12.4V346Z" fill="#fff" opacity=".17"/><path d="M33 358L41 346.5" stroke="#0b0c0f" stroke-width="1"/>')
    b.append('<rect x="12" y="361.2" width="10.5" height="3.3" rx=".7" fill="#f5f7ff"/><rect x="37.5" y="361.2" width="10.5" height="3.3" rx=".7" fill="#f5f7ff"/>')
    b.append('<path d="M12 366H22.5M37.5 366H48" stroke="#ff5a3c" stroke-width=".9"/>')
    b.append(f'<path d="M25.2 365V362.6A1.2 1.2 0 0 1 27.6 362.6V365M27.6 362.6A1.2 1.2 0 0 1 30 362.6V365M30 362.6A1.2 1.2 0 0 1 32.4 362.6V365M32.4 362.6A1.2 1.2 0 0 1 34.8 362.6V365" fill="none" stroke="{RED}" stroke-width="1"/>')
    b.append('<rect x="9.5" y="369.6" width="41" height="4.4" rx="1" fill="#2a2d34"/>')
    b.append(f'<rect x="23.5" y="372.5" width="13" height="7" rx="1.2" fill="#9ba0a8" stroke="{OUT}" stroke-width="1"/><circle cx="30" cy="376" r="1.9" fill="#3a3d44"/>')
    return svg(60, 382, "".join(b))

# ---------------- BART Fleet of the Future ----------------
def bart_roof(L, cab):
    b = [f'<rect x="9" y="1" width="52" height="8" fill="#3a3d44"/>']                                         # gangway to the next car
    if not cab: b.append(f'<rect x="9" y="{L-4}" width="52" height="8" fill="#3a3d44"/>')
    b.append(f'<rect x="3" y="4" width="64" height="{L}" rx="4.5" fill="url(#roofW)" stroke="{OUT}" stroke-width="1.3"/>')
    for x in (4.1, 63.3):                                                                                    # upper sides: silver with the blue bands at the car ends
        b.append(f'<rect x="{x}" y="9" width="2.6" height="{L-10}" fill="#aeb4bc"/>')
        b.append(f'<rect x="{x}" y="10" width="2.6" height="20" fill="#1b6fb9"/><rect x="{x}" y="{L-28}" width="2.6" height="{24 if cab else 20}" fill="#1b6fb9"/>')
    b.append(f'<rect x="12.5" y="12" width="45" height="{L-16}" rx="3" fill="none" stroke="#d2d7dd" stroke-width=".9"/>')
    b.append(hvac(14, 36, 42, 54)); b.append(hvac(14, L - 96, 42, 54))
    b.append(box(28, 118, 14, 9, "#c3c8cf", False)); b.append('<circle cx="35" cy="152" r="3.2" fill="#d9dde2" stroke="#7d838c" stroke-width=".8"/>')
    b.append(f'<path d="M35 96V114M35 131V146M35 158V{L-102}" stroke="#d2d7dd" stroke-width=".9"/>')
    return b
def bart_lead():
    L = 303; b = bart_roof(L, True); y = 4 + L - 3                                                           # y = 304: top of the front face
    b.append(f'<path d="M3 {y}H67V{y+40}Q67 {y+48} 60 {y+48}H10Q3 {y+48} 3 {y+40}Z" fill="url(#faceW)" stroke="{OUT}" stroke-width="1.3" stroke-linejoin="round"/>')
    b.append(f'<path d="M6.3 {y+3.2}H63.7V{y+24}Q63.7 {y+31} 57 {y+31}H13Q6.3 {y+31} 6.3 {y+24}Z" fill="{BLK}"/>')                 # black mask
    b.append(f'<rect x="22.5" y="{y+4.6}" width="25" height="4.6" rx=".8" fill="#241a0c"/><text x="35" y="{y+8.3}" font-family="Helvetica,Arial,sans-serif" font-size="3.3" font-weight="700" fill="#ffab1a" text-anchor="middle" letter-spacing=".3">ANTIOCH</text>')
    for x, w in ((8.6, 17.4), (44, 17.4)): b.append(f'<rect x="{x}" y="{y+10.6}" width="{w}" height="18" rx="2.4" fill="url(#glass)" stroke="#0b0c0f" stroke-width=".7"/>')
    b.append(f'<rect x="27.6" y="{y+10.6}" width="14.8" height="19.4" rx="1.2" fill="#2b3742" stroke="#0b0c0f" stroke-width=".7"/><rect x="30" y="{y+12.4}" width="10" height="11" rx="1" fill="url(#glass)"/>')
    b.append(f'<path d="M10.6 {y+11.4}H18L13 {y+28}H9.4V{y+13}Z" fill="#fff" opacity=".17"/><path d="M46 {y+11.4}H52L47.5 {y+28}H44.8Z" fill="#fff" opacity=".13"/>')
    b.append(f'<path d="M12.5 {y+28}L21 {y+15}" stroke="#0b0c0f" stroke-width="1"/>')
    for cx, k in ((10.2, 1), (59.8, -1)):                                                                    # tall slanted headlights at the lower corners
        b.append(f'<path d="M{cx-2.6*k} {y+32.2}L{cx+2.9*k} {y+33.6}V{y+41}Q{cx+2.9*k} {y+43.4} {cx} {y+43.4}Q{cx-2.6*k} {y+43.4} {cx-2.6*k} {y+41}Z" fill="#dfe5ec" stroke="#6d737c" stroke-width=".7" stroke-linejoin="round"/>'
                 f'<circle cx="{cx}" cy="{y+40.2}" r="2" fill="#fff8dc" stroke="#b9a86a" stroke-width=".4"/><circle cx="{cx+.2*k}" cy="{y+35.8}" r="1.1" fill="#ffffff"/>')
    b.append(f'<path d="M27.6 {y+31}V{y+45}M42.4 {y+31}V{y+45}" stroke="#b5bbc3" stroke-width=".8"/>')         # centre door seams
    b.append(f'<rect x="20.5" y="{y+34}" width="3.2" height="3.2" rx=".5" fill="#eef0f3" stroke="#9aa0a8" stroke-width=".6"/>')
    b.append(f'<path d="M31 {y+33.6}V{y+39.2}" stroke="#0a7abf" stroke-width="1.4" stroke-linecap="round"/><circle cx="33.1" cy="{y+37.3}" r="1.9" fill="none" stroke="#0a7abf" stroke-width="1.3"/>'
             f'<circle cx="37.7" cy="{y+37.3}" r="1.9" fill="none" stroke="{BLK}" stroke-width="1.3"/><path d="M39.6 {y+35.4}V{y+39.2}" stroke="{BLK}" stroke-width="1.4" stroke-linecap="round"/>')   # ba logo
    b.append(f'<rect x="14" y="{y+44.2}" width="42" height="5" rx="1" fill="#3a3d44"/>')
    b.append(f'<rect x="28.5" y="{y+46.5}" width="13" height="8.5" rx="1.2" fill="#2a2d34" stroke="{OUT}" stroke-width="1"/><circle cx="35" cy="{y+50.6}" r="2" fill="#565a62"/><rect x="31.5" y="{y+54.4}" width="7" height="2.8" fill="#f08a1c"/>')
    return svg(70, y + 58, "".join(b))
def bart_mid():
    L = 303; return svg(70, L + 10, "".join(bart_roof(L, False)))


# ---------------- Muni 40 ft bus (New Flyer), from memory: no photo supplied ----------------
BR = "url(#busR)"
def bus(rear=False, sign="5 FULTON"):
    L, y0, h = 172, 4, 44; fy = y0 + L; b = []
    Y = (lambda p, ln: y0 + p) if rear else (lambda p, ln: fy - p - ln)          # p = distance back from the front of the bus
    b.append(f'<rect x="4" y="{y0}" width="52" height="{L+6}" rx="5" fill="url(#roofW)" stroke="{OUT}" stroke-width="1.3"/>')
    b.append(f'<rect x="5" y="{Y(0.8, 12)}" width="50" height="12" rx="3.5" fill="{BR}"/>')                         # red cap over the front
    for p in (28, 122): b.append(f'<rect x="21" y="{Y(p, 13)}" width="18" height="13" rx="2.5" fill="#e6e9ec" stroke="#8d939c" stroke-width=".8"/>')   # roof hatches
    yy = Y(50, 62); b.append(box(13, yy, 34, 62, "#c7ccd2", False))                                                    # long roof pod
    b.append("".join(f'<path d="M15.5 {yy+k}H44.5" stroke="#a9aeb6" stroke-width=".7"/>' for k in range(6, 60, 6)))
    b.append(hvac(12, Y(140, 28), 36, 28))
    f = fy
    b.append(f'<path d="M4 {f}H56V{f+37}Q56 {f+43} 50 {f+43}H10Q4 {f+43} 4 {f+37}Z" fill="#dadde1" stroke="{OUT}" stroke-width="1.3" stroke-linejoin="round"/>')
    if not rear:
        b.append(f'<rect x="4.8" y="{f+.6}" width="50.4" height="9" fill="{BR}"/>')
        b.append(f'<rect x="10" y="{f+1.6}" width="40" height="6.6" rx=".9" fill="#1a140a"/><text x="30" y="{f+6.7}" font-family="Helvetica,Arial,sans-serif" font-size="4.6" font-weight="700" fill="#ffab1a" text-anchor="middle" letter-spacing=".2">{sign}</text>')
        b.append(f'<rect x="6.6" y="{f+10.4}" width="46.8" height="18" rx="2.6" fill="url(#glass)" stroke="#0b0c0f" stroke-width=".8"/><path d="M30 {f+10.4}V{f+28.4}" stroke="#0b0c0f" stroke-width=".8"/>')
        b.append(f'<path d="M9 {f+11}H18L12.5 {f+28}H7.4V{f+12.5}Z" fill="#fff" opacity=".17"/><path d="M33 {f+11}H39L34.5 {f+28}H32Z" fill="#fff" opacity=".12"/>')
        b.append(f'<path d="M14 {f+28}L24 {f+15}M46 {f+28}L36 {f+15}" stroke="#0b0c0f" stroke-width=".9"/>')
        for cx in (9.4, 13.8, 46.2, 50.6): b.append(f'<circle cx="{cx}" cy="{f+33}" r="1.9" fill="#fbfcff" stroke="#6d737c" stroke-width=".5"/>')
        b.append(f'<rect x="5" y="{f+29.6}" width="50" height="1.6" fill="{BR}"/>')
        b.append(f'<rect x="17" y="{f+31}" width="26" height="8.5" rx="1.4" fill="none" stroke="#23262d" stroke-width="1.3"/><path d="M25.5 {f+31}V{f+39.5}M34.5 {f+31}V{f+39.5}" stroke="#23262d" stroke-width="1"/>')   # folded bike rack
        for x in (.6, 55.6): b.append(f'<rect x="{x}" y="{f+9}" width="3.8" height="7.5" rx="1.2" fill="#23262d"/>')   # mirrors
    else:
        b.append(f'<rect x="4.8" y="{f+.6}" width="50.4" height="5" fill="{BR}"/>')
        b.append(f'<rect x="20" y="{f+7}" width="20" height="5.4" rx=".8" fill="#1a140a"/><text x="30" y="{f+11.2}" font-family="Helvetica,Arial,sans-serif" font-size="4.2" font-weight="700" fill="#ffab1a" text-anchor="middle">{sign.split()[0]}</text>')
        b.append(f'<rect x="12" y="{f+14}" width="36" height="17" rx="1.6" fill="#23262d"/>' + "".join(f'<path d="M14 {f+k}H46" stroke="#454a53" stroke-width=".8"/>' for k in (17, 20, 23, 26, 29)))
        for x in (8.2, 51.8):
            for k, c in ((16, "#e2332b"), (21, "#f5a524"), (26, "#e2332b")): b.append(f'<circle cx="{x}" cy="{f+k}" r="1.8" fill="{c}" stroke="#5a1512" stroke-width=".4"/>')
        b.append(f'<rect x="5" y="{f+32.5}" width="50" height="1.6" fill="{BR}"/>')
    b.append(f'<rect x="6" y="{f+38}" width="48" height="4.6" rx="1.2" fill="#2a2d34"/>')
    return svg(60, f + 46, "".join(b))

def bus_side(sign="27"):
    b = []
    b.append(f'<path d="M3 36H247V79Q247 83 243 83H7Q3 83 3 79Z" fill="#dadde1" stroke="{OUT}" stroke-width="1.3" stroke-linejoin="round"/>')          # the side facing us
    for cx in (62, 197): b.append(f'<path d="M{cx-10.5} 83A10.5 10.5 0 0 1 {cx+10.5} 83Z" fill="#2a2d34"/><circle cx="{cx}" cy="82" r="7.6" fill="#17191d"/><circle cx="{cx}" cy="82" r="3.2" fill="#9096a0"/>')
    b.append('<rect x="8" y="44" width="228" height="15.5" rx="2.2" fill="url(#glass)" stroke="#0b0c0f" stroke-width=".7"/>')
    b.append("".join(f'<path d="M{x} 44V59.5" stroke="#0b0c0f" stroke-width=".9"/>' for x in (32, 56, 80, 104, 134, 158, 182, 206)))
    b.append('<path d="M10 44.6H24L17 59H9V46Z" fill="#fff" opacity=".15"/><path d="M138 44.6H150L143 59H136Z" fill="#fff" opacity=".12"/>')
    for x in (108, 212): b.append(f'<rect x="{x}" y="42.5" width="20" height="38" rx="1.2" fill="#c9cdd3" stroke="#5c626b" stroke-width=".8"/><rect x="{x+1.8}" y="44.5" width="7.4" height="27" rx=".8" fill="#2b3742"/><rect x="{x+10.8}" y="44.5" width="7.4" height="27" rx=".8" fill="#2b3742"/>')
    b.append(f'<rect x="3.7" y="62.5" width="104" height="3.4" fill="{BR}"/><rect x="128.3" y="62.5" width="83.4" height="3.4" fill="{BR}"/><rect x="232.3" y="62.5" width="14" height="3.4" fill="{BR}"/>')
    b.append(f'<path d="M236 37H246.3V60H238.5Z" fill="{BR}"/><rect x="244" y="72" width="3.6" height="8" rx="1" fill="#2a2d34"/><circle cx="244.6" cy="68.5" r="1.5" fill="#fbfcff"/>')
    b.append(f'<rect x="3" y="3" width="244" height="36" rx="5" fill="url(#roofWv)" stroke="{OUT}" stroke-width="1.3"/>')                                  # the roof
    b.append(f'<rect x="233" y="4" width="13" height="34" rx="3.5" fill="{BR}"/>')
    for x in (206, 112): b.append(f'<rect x="{x}" y="12" width="13" height="18" rx="2.5" fill="#e6e9ec" stroke="#8d939c" stroke-width=".8"/>')
    b.append(box(135, 8, 62, 26, "#c7ccd2", False)); b.append("".join(f'<path d="M{x} 10.5V31.5" stroke="#a9aeb6" stroke-width=".7"/>' for x in range(141, 195, 6)))
    b.append('<rect x="80" y="6.5" width="27" height="29" rx="2" fill="url(#unit)" stroke="#474c55" stroke-width="1"/>' + "".join(f'<circle cx="93.5" cy="{cy}" r="5.6" fill="#585d66" stroke="#2c3038" stroke-width=".8"/><circle cx="93.5" cy="{cy}" r="1.4" fill="#a2a7af"/>' for cy in (14, 28)))
    return svg(250, 92, "".join(b))

# ---------------- F line historic PCC streetcar, Muni green and cream, from memory: no photo supplied ----------------
GRN = "#2f6f50"
def pcc(rear=False):
    L, y0, h, c = 201, 4, 43, 11; t = y0 + L - 5; b = []                         # t: where the roof meets the end facing us, at the sides
    yc = lambda y, x: y + c * 2 * ((x - 4) / 51) * (1 - (x - 4) / 51)            # the end is rounded: everything on it follows this curve
    arc = lambda y, x1=4, x2=55: f"M{x1} {yc(y, x1):.2f} Q29.5 {2*yc(y, 29.5)-0.5*(yc(y, x1)+yc(y, x2)):.2f} {x2} {yc(y, x2):.2f}"
    band = lambda ya, yb, x1, x2: arc(ya, x1, x2) + f" L{x2} {yc(yb, x2):.2f} Q29.5 {2*yc(yb, 29.5)-0.5*(yc(yb, x1)+yc(yb, x2)):.2f} {x1} {yc(yb, x1):.2f} Z"
    b.append(f'<path d="{band(0 + t, t + h, 4, 55)}" fill="{GRN}" stroke="{OUT}" stroke-width="1.3" stroke-linejoin="round"/>')                       # the end facing us
    b.append(f'<path d="{band(t + 21.5, t + 28, 4.6, 54.4)}" fill="#f1e9cf"/>')                                                                       # cream belt
    if not rear:
        b.append(f'<path d="{band(t + 5.5, t + 20, 8.5, 28)}" fill="url(#glass)" stroke="#0b0c0f" stroke-width=".7"/><path d="{band(t + 5.5, t + 20, 31, 50.5)}" fill="url(#glass)" stroke="#0b0c0f" stroke-width=".7"/>')
        b.append(f'<path d="M12 {yc(t+19, 12):.1f}L20 {yc(t+8, 20):.1f}M47 {yc(t+19, 47):.1f}L39 {yc(t+8, 39):.1f}" stroke="#0b0c0f" stroke-width=".9"/>')
        b.append(f'<circle cx="29.5" cy="{t+40.5}" r="3.3" fill="#fff8dc" stroke="#6b6650" stroke-width=".9"/><circle cx="29.5" cy="{t+40.5}" r="1.5" fill="#ffffff"/>')
        b.append(f'<path d="M9 {yc(t+32.5, 9):.1f}L24.5 {t+40}M50 {yc(t+32.5, 50):.1f}L34.5 {t+40}" stroke="#f1e9cf" stroke-width="1.6" stroke-linecap="round"/>')   # the cream "wings"
    else:
        for x1, x2 in ((9, 21), (23.5, 35.5), (38, 50)): b.append(f'<path d="{band(t + 7, t + 19, x1, x2)}" fill="url(#glass)" stroke="#0b0c0f" stroke-width=".7"/>')
        for x in (12, 47): b.append(f'<circle cx="{x}" cy="{yc(t+35, x):.1f}" r="1.9" fill="#e2332b" stroke="#5a1512" stroke-width=".4"/>')
    b.append(f'<path d="{arc(t + h - 2.4, 6, 53)}" fill="none" stroke="#3a3d44" stroke-width="3"/><path d="{arc(t + h - 2.8, 7, 52)}" fill="none" stroke="#c3c8cf" stroke-width="1.3"/>')   # bumper
    roof = lambda xi, top, yb, r: f"M{4+xi} {yc(yb, 4+xi):.2f} V{top+r} Q{4+xi} {top} 29.5 {top} Q{55-xi} {top} {55-xi} {top+r} V{yc(yb, 55-xi):.2f} Q29.5 {2*yc(yb, 29.5)-yc(yb, 4+xi):.2f} {4+xi} {yc(yb, 4+xi):.2f} Z"
    b.append(f'<path d="{roof(0, y0, t, 22)}" fill="{GRN}" stroke="{OUT}" stroke-width="1.3" stroke-linejoin="round"/>')
    b.append(f'<path d="{roof(3.6, y0 + 3.6, t - 4, 19)}" fill="url(#cream)" stroke="#8f8a70" stroke-width=".7"/>')
    b.append(f'<rect x="22" y="{y0+34}" width="15" height="{L-78}" rx="4" fill="#e6dec2" stroke="#a59f84" stroke-width=".7"/>')                        # roof vent strip
    if not rear:
        b.append(f'<rect x="19" y="{yc(t-1, 29.5)-4.2:.1f}" width="21" height="5" rx=".8" fill="#1a140a"/><text x="29.5" y="{yc(t-1, 29.5)-.4:.1f}" font-family="Helvetica,Arial,sans-serif" font-size="3.5" font-weight="700" fill="#ffab1a" text-anchor="middle">F MARKET</text>')
        pb, pe = t - 92, y0 + 7                                                                                                                         # pole trails to the far (rear) end
    else: pb, pe = y0 + 96, t - 2
    b.append(f'<path d="M29.5 {pb}V{pe}" stroke="#2a2d34" stroke-width="1.8" stroke-linecap="round"/><path d="M29.5 {pb}V{pe}" stroke="#7b808a" stroke-width=".6"/>')
    b.append(f'<rect x="25.5" y="{pb-4}" width="8" height="8" rx="1.5" fill="#4a4e57" stroke="#23262d" stroke-width=".8"/><rect x="27.6" y="{pe-2.2}" width="3.8" height="4.4" rx="1" fill="#17191d"/>')
    return svg(59, t + h + 10, "".join(b))

# Powell-style cable car. The open end with its headlight faces down the sprite.
def cable():
    wood, brass, ivory = "#852638", "#efb950", "#ffefc6"
    b = [
        '<rect x="7" y="11" width="45" height="154" rx="4" fill="#262329"/>',
        '<path d="M4 63H55V157H4Z" fill="#b67540" stroke="#37231e" stroke-width="2"/>',
        f'<rect x="8" y="51" width="43" height="109" rx="2" fill="{wood}" stroke="{OUT}" stroke-width="2"/>',
        '<path d="M10 115H49V149H10Z" fill="url(#glass)"/>',
        '<path d="M12 143L25 122H31L18 143ZM36 143L44 130V136L40 143Z" fill="white" opacity=".23"/>',
    ]
    for x in (4, 55):
        b.append(f'<path d="M{x} 65V155" stroke="{brass}" stroke-width="2.5"/>')
        for y in (73, 90, 107, 124, 141):
            b.append(f'<circle cx="{x}" cy="{y}" r="2" fill="{ivory}" stroke="#452621"/>')
    for x in (10, 22, 37, 49):
        b.append(f'<path d="M{x} 115V146" stroke="{ivory}" stroke-width="2.8"/>')
    b.extend([
        f'<path d="M8 143H51V150H8Z" fill="{ivory}"/>',
        f'<path d="M10 152H49V158H10Z" fill="none" stroke="{brass}"/>',
        '<path d="M6 161H53" stroke="#27232a" stroke-width="4" stroke-linecap="round"/>',
        f'<circle cx="29.5" cy="151" r="6" fill="{brass}" stroke="#432124" stroke-width="1.6"/>',
        '<circle cx="29.5" cy="151" r="4" fill="#fffde7"/>',
        f'<rect x="2" y="4" width="55" height="119" rx="4" fill="{wood}" stroke="{OUT}" stroke-width="2"/>',
        '<rect x="5" y="7" width="49" height="111" rx="3" fill="url(#cream)" stroke="#e8b044" stroke-width="2"/>',
        '<rect x="12" y="17" width="35" height="95" rx="4" fill="#562625" opacity=".5"/>',
        f'<rect x="12" y="11" width="35" height="98" rx="3" fill="{wood}" stroke="#52222a" stroke-width="1.5"/>',
        '<path d="M16 15H43V100H16Z" fill="#b6363a" stroke="#ffcd75"/>',
    ])
    for x in (20, 25, 30, 35, 40):
        b.append(f'<path d="M{x} 16V99" stroke="#f07055" opacity=".65"/>')
    for x in range(16, 44, 6):
        b.append(f'<rect x="{x}" y="102" width="4" height="5" fill="#2c3741" stroke="{brass}" stroke-width=".65"/>')
    b.append(f'<path d="M4 120H55" stroke="{brass}" stroke-width="1.7"/>')
    return svg(59, 170, "".join(b))

# Caltrain electric cab car. The city map orients the cab toward the top.
def caltrain():
    b = [
        '<path d="M12 349H58V361H12Z" fill="#373e48"/>',
        '<path d="M3 352V39Q3 4 22 4H48Q67 4 67 39V352Z" fill="url(#roofG)" stroke="#20242e" stroke-width="1.6"/>',
        '<path d="M6 350V46H64V350" stroke="#c72932" stroke-width="4" fill="none"/>',
        '<path d="M5 52V35Q6 3 23 3H47Q64 3 65 35V52Z" fill="url(#busR)" stroke="#551c25" stroke-width="1.5"/>',
        '<path d="M9 35L13 14Q35 4 57 14L61 35Q35 49 9 35Z" fill="url(#glass)" stroke="#121923" stroke-width="3"/>',
        '<path d="M17 16L29 13L20 35L13 33Z" fill="white" opacity=".26"/>',
        '<path d="M14 38Q35 48 56 38" stroke="white" stroke-width="2" fill="none"/>',
        '<path d="M14 55H56V341H14Z" fill="none" stroke="#9297a1"/>',
    ]
    for x in (12,58):
        b.append(f'<circle cx="{x}" cy="43" r="3.3" fill="#fffcdb" stroke="#723634"/>')
    for x in (4,60):
        for y in (101,283):
            b.append(f'<rect x="{x}" y="{y}" width="6" height="22" rx="1" fill="#343e4a"/>')
    b.extend([hvac(14,63,42,43), box(17,120,36,26), box(18,154,34,14),
              box(16,184,38,73,"#b7bbc0",False), hvac(14,282,42,48),
              '<path d="M18 249L35 202L52 249M10 200H60M15 196H55" stroke="#373d46" stroke-width="3" fill="none"/>',
              '<path d="M30 222L35 202L41 222" stroke="#cf3b30" stroke-width="2" fill="none"/>'])
    return svg(70,362,"".join(b))

# Intermediate electric coach. Square inter-car gangways at both ends
# distinguish the coaches from the two red driving cabs.
def caltrain_mid():
    b = [
        '<rect x="12" y="1" width="46" height="360" rx="3" fill="#373e48"/>',
        '<rect x="3" y="10" width="64" height="342" rx="5" fill="url(#roofG)" stroke="#20242e" stroke-width="1.6"/>',
        '<path d="M6 14V348M64 14V348" stroke="#c72932" stroke-width="4"/>',
        '<path d="M14 22H56V340H14Z" fill="none" stroke="#9297a1"/>',
    ]
    for y in (4, 7, 355, 358):
        b.append(f'<path d="M15 {y}H55" stroke="#808699" stroke-width="1.5"/>')
    for x in (4, 60):
        for y in (62, 278):
            b.append(f'<rect x="{x}" y="{y}" width="6" height="22" rx="1" fill="#343e4a"/>')
    b.extend([
        hvac(14, 32, 42, 47), box(16, 91, 38, 28),
        box(16, 139, 38, 84, "#b7bbc0", False),
        box(16, 243, 38, 28), hvac(14, 283, 42, 47),
        '<path d="M19 150H51M19 212H51M35 150V212" stroke="#9098a3" fill="none"/>',
    ])
    return svg(70, 362, "".join(b))

import base64
S = {"caltrain_mid": caltrain_mid(), "cable": cable(), "caltrain": caltrain(), "lrv": lrv(), "bart_lead": bart_lead(), "bart_mid": bart_mid(), "bus": bus(), "bus_rear": bus(True), "bus_side": bus_side(), "pcc": pcc(), "pcc_rear": pcc(True)}
S["lrv_tail"] = S["lrv"].replace('fill="#f5f7ff"', 'fill="#ff3b30"')            # the same car seen from behind: red tail lights
for n, s in S.items(): open(f"veh/sprites/{n}.svg", "w").write(s)
u = lambda n: "data:image/svg+xml;base64," + base64.b64encode(S[n].encode()).decode()
im = lambda n, k: f'<img src="{u(n)}" style="zoom:{k}">'
html = f"""<body style="margin:0;background:#74777d;font:12px sans-serif;color:#fff"><div style="display:flex;gap:34px;padding:18px;align-items:flex-start">
{im('bus', 3.4)}{im('bus_rear', 3.4)}{im('cable', 3.1)}{im('pcc', 3.1)}{im('pcc_rear', 3.1)}<div>{im('bus_side', 2.6)}<p>bus on a cross street</p>
<div style="display:flex;gap:8px;align-items:flex-end;margin-top:20px">{im('lrv', .292)}{im('lrv_tail', .292)}{im('bart_lead', .292)}{im('bus', .292)}{im('bus_rear', .292)}{im('pcc', .292)}{im('bus_side', .292)}<span>sizes in the preview</span></div></div></div></body>"""
open("veh/check_surface.html", "w").write(html)
