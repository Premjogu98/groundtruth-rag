"""Generate a large, entirely fictional test document plus questions whose answers are known.

The document is the operations manual of a made-up railway ("Meridian Valley Railway"). Facts are
generated from a fixed seed, so the file and the answer key are reproducible. Many sections share
the same shape and similar numbers (150 stations, 20 train classes, 60 incident codes), which is
what makes retrieval hard: the right chunk has to be found by name, not by topic alone.

    python make_doc.py <out.md> <questions.json>                       # the 68 KB manual
    python make_doc.py <out.txt> <questions.json> --scale 15 --format txt  # ~1 MB plain text

--scale multiplies the number of stations, train classes and incident codes (more content, same
kinds of questions). --format txt writes plain text: no Markdown headings or bold.
"""
import argparse
import json
import random
import sys

R = random.Random(20261212)
SCALE = 1

SYL = ["ash", "bel", "cor", "dun", "el", "fen", "gar", "hol", "ist", "jor", "kel", "lan", "mor", "nes",
       "oak", "pel", "quin", "ros", "sel", "tor", "ul", "ver", "wen", "yar", "zan", "brae", "cal", "dra"]
ENDS = ["ford", "wick", "mere", "ton", "by", "dale", "holm", "stead", "bridge", "well", "field", "cross"]
FIRST = ["Alma", "Bram", "Cora", "Dario", "Edda", "Femi", "Greta", "Hugo", "Ines", "Jonas", "Kaia", "Lior",
         "Maren", "Nils", "Odile", "Pavel", "Quilla", "Rafe", "Signe", "Tarek", "Una", "Viggo", "Wren", "Yara"]
LAST = ["Ashdown", "Brennick", "Calloway", "Dunmore", "Elsted", "Farrow", "Galbraith", "Hollis", "Ingram",
        "Jessop", "Kittredge", "Lowther", "Marchetti", "Northcott", "Okafor", "Pemberton", "Quayle",
        "Rourke", "Sallow", "Thorne", "Underhill", "Vance", "Whitlock", "Yeoman"]
FEATURES = ["a restored 1890s waiting room", "a rooftop solar array", "a covered footbridge", "a heritage clock tower",
            "a cycle hub with repair stand", "a glass canopy over all platforms", "a community garden on platform 1",
            "an underpass decorated by local schools", "a staffed lost-property desk", "a weather station on the roof"]
FAULTS = ["points failure", "track circuit failure", "overhead line damage", "level crossing fault", "train door fault",
          "fire alarm activation", "trespass on the line", "animal on the line", "flooding at track level",
          "signal lamp failure", "axle counter disturbance", "brake test failure", "fallen tree", "platform overcrowding",
          "lift out of service", "CCTV outage", "ticket gate failure", "lineside fire", "landslip warning",
          "heat speed restriction"]


def uniq(gen, seen):
    while True:
        v = gen()
        if v not in seen:
            seen.add(v)
            return v


def build():
    seen: set = set()
    stations = []
    big = SCALE > 1  # bigger documents need wider id ranges; scale 1 keeps the original manual byte for byte
    huge = SCALE > 60  # beyond this the ranges above run out of unique names and codes

    def initial():
        return R.choice("ABCDEFGHJKLMNPRSTVW") + "."

    for _ in range(150 * SCALE):
        name = uniq(lambda: ("".join(R.choice(SYL) for _ in range(3 if huge else 2)) + R.choice(ENDS)).capitalize(), seen)
        code = uniq(lambda: "".join(R.choice("ABCDEFGHJKLMNPRSTVWXZ") for _ in range(4 if huge else 3)), seen)
        stations.append({
            "name": name, "code": code, "opened": R.randint(1862, 2019), "platforms": R.randint(2, 11),
            "manager": uniq((lambda: f"{R.choice(FIRST)} {initial()} {initial()} {R.choice(LAST)}") if huge
                            else (lambda: f"{R.choice(FIRST)} {initial()} {R.choice(LAST)}") if big
                            else (lambda: f"{R.choice(FIRST)} {R.choice(LAST)}"), seen),
            "step_free": R.random() < 0.7, "parking": R.choice([0, 40, 85, 120, 160, 240, 310, 420]),
            "bikes": R.randint(1, 30) * 4, "feature": R.choice(FEATURES), "zone": R.randint(1, 6),
        })
    classes = []
    for _ in range(min(20 * SCALE, 300)):
        classes.append({
            "num": uniq(lambda: R.randint(140, 899), seen),
            "builder": R.choice(["Corvane Works", "Halden Rail Systems", "Tessaline Motors", "Brightwater Foundry"]),
            "speed": R.choice([100, 120, 140, 160, 175, 200]), "seats": R.randint(160, 620),
            "introduced": R.randint(1979, 2025), "power": R.choice(["diesel", "electric", "battery-electric", "hydrogen"]),
            "cars": R.choice([2, 3, 4, 5, 6, 8, 10]),
        })
    codes = []
    for f in FAULTS * 3 * SCALE:
        codes.append({"code": uniq((lambda: f"MV-{R.randint(100000, 999999)}") if huge else (lambda: f"MV-{R.randint(1000, 9999)}") if big else (lambda: f"MV-{R.randint(100, 999)}"), seen),
                      "fault": f,
                      "ext": uniq((lambda: R.randint(200000, 899999)) if huge else (lambda: R.randint(20000, 89999)) if big else (lambda: R.randint(2000, 8999)), seen),
                      "minutes": R.choice([5, 10, 15, 20, 30, 45]), "level": R.choice(["Amber", "Red", "Black"])})
    return stations, classes, codes


def write_doc(stations, classes, codes) -> str:
    L: list[str] = []
    w = L.append
    w("# Meridian Valley Railway — Network Operations Manual\n")
    w("Edition 14 · Internal use. The Meridian Valley Railway (MVR) is a fictional regional railway invented to test "
      "retrieval-augmented generation. Every station, person, number and rule in this manual is made up; no AI model was "
      "trained on it, so any correct answer about it must come from retrieval.\n")
    w(f"The network runs {len(stations)} stations across six fare zones, operated from the Central Control Room at Ostrava Junction "
      "(not a station listed below). This manual has six parts: customer policies, operating rules, the station "
      "directory, the train fleet, incident codes, and the timetable change log.\n")

    w("## Part 1 — Customer policies\n")
    w("### Delay compensation\n")
    w("Passengers delayed at their destination are compensated as a share of the single fare: 25% for a delay of "
      "15 to 29 minutes, 50% for 30 to 59 minutes, and 100% for 60 minutes or more. Claims must be made within "
      "28 days of the journey. Compensation is paid to the original payment card, or as travel vouchers if the passenger "
      "prefers. Season ticket holders are compensated per journey at a daily rate of the season price divided by 40.\n")
    w("### Refunds\n")
    w("Unused advance tickets can be refunded until 18:00 on the day before travel, minus an admin fee of 4 credits. "
      "Unused flexible tickets can be refunded for 30 days after the date shown on the ticket, without a fee. "
      "Railcards cannot be refunded once the first journey has been made.\n")
    w("### Luggage, animals and bicycles\n")
    w("Each passenger may bring two large items of luggage and one small bag. Dogs travel free, with a maximum of two dogs "
      "per passenger, and must stay on a lead and off the seats. Folding bicycles may travel at any time. Non-folding "
      "bicycles must be reserved at least 48 hours in advance and are not allowed on peak trains arriving in zone 1 "
      "between 07:00 and 09:30.\n")
    w("### Lost property\n")
    w("Lost property is kept for 21 days at the station where it was handed in, then transferred to the central store at "
      "Ostrava Junction for a further 60 days. Perishable items are disposed of after 24 hours. Collecting an item costs "
      "3 credits, waived for passports, medication and children's items.\n")
    w("### Accessibility assistance\n")
    w("Passengers can book assistance up to 2 hours before travel through the Passenger Assist line. Staff at step-free "
      "stations provide a ramp for every train. At stations without step-free access, MVR arranges an accessible taxi to "
      "the nearest step-free station at no cost to the passenger.\n")

    w("## Part 2 — Operating rules\n")
    w("### Weather\n")
    w("In fog with visibility below 200 metres, drivers must not exceed 60 km/h. When rail temperature exceeds 46 °C a heat "
      "speed restriction of 80 km/h applies on all ballasted track. In wind gusts above 90 km/h, services on the Coastal "
      "Branch are suspended.\n")
    w("### Signals passed at danger\n")
    w("A driver who passes a signal at danger (SPAD) must stop, must not move the train again without authority, and must "
      "report to the signaller within 10 minutes. The driver is then withdrawn from driving duties for at least 48 hours "
      "pending a review.\n")
    w("### Working hours\n")
    w("Drivers may work at most 9 hours of driving in a shift and must have at least 12 hours of rest between shifts. "
      "Overtime is capped at 36 hours a month for all operational staff. A shift that starts between 00:00 and 05:00 counts "
      "as a night shift and is paid at 1.3 times the base rate.\n")
    w("### Dispatch\n")
    w("Trains are dispatched only when the platform is clear and all doors show the green interlock light. The standard "
      "dwell time is 45 seconds at zone 1 stations and 30 seconds elsewhere.\n")

    w("## Part 3 — Station directory\n")
    w("Stations are listed in network order. Each entry gives the station's three-letter code, when it opened, its "
      "platforms, who manages it and what facilities it has.\n")
    for s in stations:
        w(f"### {s['name']} ({s['code']})\n")
        access = ("is fully step-free, with lifts to every platform" if s["step_free"]
                  else "is not step-free; passengers needing level access are offered an accessible taxi")
        park = f"a car park with {s['parking']} spaces" if s["parking"] else "no car park"
        w(f"{s['name']} station, code {s['code']}, opened in {s['opened']} and lies in fare zone {s['zone']}. It has "
          f"{s['platforms']} platforms and is managed by {s['manager']}. The station {access}. It has {park} and "
          f"{s['bikes']} covered bicycle spaces. Visitors often mention {s['feature']}.\n")

    w("## Part 4 — Train fleet\n")
    w(f"MVR runs {len(classes)} classes of train. Class numbers are unique; units are numbered from the class number upward.\n")
    for c in classes:
        w(f"### Class {c['num']}\n")
        w(f"The Class {c['num']} is a {c['power']} multiple unit built by {c['builder']} and introduced in "
          f"{c['introduced']}. Each unit has {c['cars']} cars and {c['seats']} seats, and its top speed in service is "
          f"{c['speed']} km/h.\n")

    w("## Part 5 — Incident codes\n")
    w("Control staff log every incident with an MVR code. The code tells the response team what to do first and whom to call.\n")
    for c in codes:
        w(f"- **{c['code']}** — {c['fault']}. Severity {c['level']}. Call extension {c['ext']}; a first update to Central "
          f"Control is due within {c['minutes']} minutes.\n")

    w("## Part 6 — Timetable change log\n")
    for y in range(2014, 2027):
        s1, s2 = R.sample(stations, 2)
        c = R.choice(classes)
        w(f"### {y}\n")
        w(f"In {y} the timetable added {R.randint(2, 18)} weekday services. {s1['name']} gained a stop on the Coastal "
          f"Branch, {s2['name']} lost its late-evening service after a review, and Class {c['num']} units took over the "
          f"{R.choice(['Northern', 'Riverside', 'Upland', 'Coastal'])} Line.\n")

    w("## Contact\n")
    w("Passenger Assist line: 0800 600 4471, open 06:00–23:00 every day. Central Control is reached through the "
      "extensions listed in Part 5.\n")
    return "\n".join(L)


def to_text(md: str) -> str:
    """Markdown -> plain text: headings become capitalised lines, bold and list markers go."""
    out = []
    for line in md.split("\n"):
        if line.startswith("# "):
            t = line[2:]; out += [t.upper(), "=" * len(t)]
        elif line.startswith("## "):
            t = line[3:]; out += [t.upper(), "-" * len(t)]
        elif line.startswith("### "):
            out.append(line[4:])
        elif line.startswith("- "):
            out.append(line[2:].replace("**", ""))
        else:
            out.append(line.replace("**", ""))
    return "\n".join(out)


def questions(stations, classes, codes, DOC) -> list[dict]:
    Q = []

    def q(cat, question, answer, snippet):
        Q.append({"category": cat, "question": question, "answer": answer, "snippet": snippet, "expected_doc": DOC})

    q("policy", "What share of the fare is compensated for a 45 minute delay?", ["50%"], "50% for 30 to 59 minutes")
    q("policy", "Within how many days must a delay compensation claim be made?", ["28"], "within 28 days of the journey")
    q("policy", "Until when can an advance ticket be refunded?", ["18:00"], "until 18:00 on the day before travel")
    q("policy", "How many dogs can one passenger bring?", ["two|2"], "maximum of two dogs")
    q("policy", "How far in advance must a non-folding bicycle be reserved?", ["48"], "at least 48 hours in advance")
    q("policy", "How long is lost property kept at the station?", ["21"], "kept for 21 days")
    q("policy", "How much does it cost to collect lost property?", ["3"], "costs 3 credits")
    q("policy", "What speed limit applies in fog?", ["60"], "must not exceed 60 km/h")
    q("policy", "Within how many minutes must a driver report a SPAD to the signaller?", ["10"], "within 10 minutes")
    q("policy", "What is the monthly overtime cap for operational staff?", ["36"], "capped at 36 hours a month")
    q("policy", "What is the standard dwell time at zone 1 stations?", ["45"], "45 seconds at zone 1")
    q("policy", "What is the phone number of the Passenger Assist line?", ["0800 600 4471"], "0800 600 4471")
    for s in R.sample(stations, 14):
        q("station", f"How many platforms does {s['name']} station have?", [str(s["platforms"])],
          f"{s['platforms']} platforms and is managed by {s['manager']}")
        q("station", f"Who manages {s['name']} station?", [s["manager"]], f"managed by {s['manager']}")
    for s in R.sample(stations, 4):
        q("station", f"Which station has the code {s['code']}?", [s["name"]], f"code {s['code']}")
    for c in R.sample(classes, 6):
        q("fleet", f"How many seats does a Class {c['num']} unit have?", [str(c["seats"])], f"{c['seats']} seats")
        q("fleet", f"Who built the Class {c['num']}?", [c["builder"]], f"built by {c['builder']}")
    for c in R.sample(codes, 10):
        q("incident", f"Which extension do I call for incident code {c['code']}?", [str(c["ext"])], f"Call extension {c['ext']};")
    for question in ["What is the Wi-Fi password on MVR trains?", "Who is the chief executive of the Meridian Valley Railway?",
                     "How much does a zone 1 to zone 6 single ticket cost?", "What is the capital of France?",
                     "When was Ostrava Junction station opened?", "What colour are Class 999 trains painted?"]:
        q("unanswerable", question, [], "")
    return Q


def main() -> None:
    global SCALE
    ap = argparse.ArgumentParser()
    ap.add_argument("out")
    ap.add_argument("questions")
    ap.add_argument("--scale", type=int, default=1)
    ap.add_argument("--format", choices=["md", "txt"], default="md")
    a = ap.parse_args()
    SCALE, out_md, out_q = a.scale, a.out, a.questions
    stations, classes, codes = build()
    text = write_doc(stations, classes, codes)
    if a.format == "txt":
        text = to_text(text)
    with open(out_md, "w", encoding="utf-8") as f:
        f.write(text)
    from pathlib import Path
    Q = questions(stations, classes, codes, Path(out_md).name)
    with open(out_q, "w", encoding="utf-8") as f:
        json.dump(Q, f, indent=1)
    print(f"{out_md}: {len(text):,} characters, {len(text.split()):,} words · {len(Q)} questions")


if __name__ == "__main__":
    main()
