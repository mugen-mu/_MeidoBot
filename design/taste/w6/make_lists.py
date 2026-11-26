#!/usr/bin/env python3
"""Волна 6: раскладка кандидатов (w6/pool.json, его делает fetch_titles.py build) по спискам → w6/titles.json.

Списки (тайтл попадает в первый подходящий):
  1. «Сошлось у многих любимых» — больше всего любимых, на которые тайтл похож (самый горячий список);
  2. тематические по жанрам: романтика и школа, этти и гарем, фэнтези и исэкай, комедия, драма и тайны, экшен и сверхсилы, остальное.
В подписи каждого списка — на какие именно любимые тайтлы он похож (названия из его же отметок; в git попадают только названия, не оценки).
Запуск: python -X utf8 -I design/taste/w6/make_lists.py
"""
import json
import re
import sys
from collections import Counter
from pathlib import Path

HERE = Path(__file__).resolve().parent
POOL = HERE / "pool.json"
OUT = HERE / "titles.json"
MAX_LIST = 40
MIN_LIST = 20

G = {"action": 1, "adventure": 2, "comedy": 4, "mystery": 7, "drama": 8, "ecchi": 9, "fantasy": 10, "magic": 16, "romance": 22, "school": 23,
     "scifi": 24, "shoujo": 25, "shounen": 27, "sports": 30, "superpower": 31, "harem": 35, "slice": 36, "supernatural": 37, "psychological": 40,
     "thriller": 41, "seinen": 42, "music": 19, "game": 11, "historical": 13, "parody": 20, "military": 38, "josei": 43, "vampire": 32, "demons": 6}

SUBS = {"rom": "Школьные и взрослые истории любви, похожие на ваши любимые романтические комедии.", "ecchi": "Этти и гаремы, похожие на ваши любимые.",
        "fan": "Фэнтези, магия и исэкай, похожие на то, что вам понравилось.", "com": "Комедии и повседневность в духе ваших любимых.",
        "dra": "Драмы, детективы и психологические истории, похожие на ваши любимые.", "act": "Экшен, приключения и сверхсилы, похожие на любимое.",
        "oth": "Остальное, что похоже на ваши любимые."}
# (id, заголовок, условие по жанрам)
THEMES = [
    ("rom", "Романтика и школа", lambda g: G["romance"] in g and (G["school"] in g or G["comedy"] in g or G["slice"] in g or G["shoujo"] in g)),
    ("ecchi", "Этти и гарем", lambda g: G["ecchi"] in g or G["harem"] in g),
    ("fan", "Фэнтези и исэкай", lambda g: G["fantasy"] in g or G["magic"] in g),
    ("com", "Комедия и повседневность", lambda g: G["comedy"] in g or G["slice"] in g or G["parody"] in g),
    ("dra", "Драма, тайны и психология", lambda g: bool(g & {G["drama"], G["mystery"], G["psychological"], G["thriller"], G["romance"]})),
    ("act", "Экшен и сверхсилы", lambda g: bool(g & {G["action"], G["superpower"], G["supernatural"], G["adventure"], G["shounen"], G["scifi"], G["sports"], G["game"]})),
]


BLOCK = re.compile(r"aikatsu|pripara|doraemon|shin-chan|hello kitty|pokemon|pocket monsters|precure|anpanman|akage no anne|ie naki ko|jungle wa itsumo|akachan to boku", re.I)  # детское


def keep(a: dict) -> bool:
    """Отсев по правилу «не гнать объём»: что-то старое и малоизвестное он закрывает не глядя. Похожее на 2+ любимых берём всегда;
    на одно — только если свежее и с хорошей оценкой, или очень высоко оценено; без связи с любимыми (набор «по жанрам») — только фильмы и сериалы
    с хорошей оценкой, ONA без связи отсекаем (это в основном китайские ONA, о которых он вряд ли слышал)."""
    year = int(a["on"][:4]) if a.get("on") else 0
    if BLOCK.search(a.get("orig") or ""):
        return False
    if year < 2000 and a["n"] < 3 and a["score"] < 8.2:
        return False
    if a["n"] >= 2:
        return a["score"] >= 6.9
    if a["n"] == 1:
        return (year >= 2005 and a["score"] >= 7.0) or a["score"] >= 7.8
    if a["kind"] not in ("movie", "tv"):
        return False
    return a["score"] >= (7.4 if a["kind"] == "movie" else 7.3) and year >= 2000


def clip(s: str, n: int) -> str:
    return s if len(s) <= n else s[:n].rsplit(" ", 1)[0].rstrip(" ,:;—-") + "…"


def item(a: dict) -> dict:
    out = {"id": a["id"], "ru": (a.get("ru") or a.get("orig") or "").strip(), "orig": (a.get("orig") or "").strip(), "year": int(a["on"][:4]) if a.get("on") else None}
    if a.get("status") == "released" and (a.get("episodes") or 0) > 0:
        out["episodes"] = a["episodes"]
    tag = {"movie": "фильм", "ova": "ОВА", "ona": "ONA"}.get(a["kind"], "")
    if a.get("status") == "ongoing":
        tag = (tag + ", " if tag else "") + "идёт сейчас"
    if a["n"] >= 2:
        tag = (tag + ", " if tag else "") + f"похоже на {a['n']} ваших любимых"
    if tag:
        out["tag"] = tag
    return out


def sub_for(items: list[dict], names: dict[int, str]) -> str:
    """Названия любимых в файлы git не кладём (это его личные отметки): в подписи только число и сколько в среднем любимых на строку."""
    return ""


def main() -> int:
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
    d = json.loads(POOL.read_text(encoding="utf-8"))
    names = {r["id"]: r["ru"] for r in d["loved"]}
    pool = [a for a in d["pool"] if keep(a)]
    pool.sort(key=lambda a: -a["rank"])
    print("в пуле", len(pool), "из", len(d["pool"]))
    lists = []
    taken: set[int] = set()
    # 1. самый горячий список
    hot = [a for a in pool if a["n"] >= 3][:MAX_LIST]
    for a in hot:
        taken.add(a["id"])
    lists.append({"id": "hot", "t": "Сошлось у многих любимых", "sub": "Похоже сразу на несколько ваших любимых: это самый вероятный список. Справа от названия написано, на сколько ваших любимых тайтлов он похож.", "items": [item(a) for a in hot]})
    # 2. фильмы (любые, которых нет в «горячем»): отдельные списки, фильмы он узнаёт по названию быстрее всего
    films = [a for a in pool if a["id"] not in taken and a["kind"] == "movie"]
    for k, i in enumerate(range(0, len(films), MAX_LIST), 1):
        ch = films[i:i + MAX_LIST]
        if len(ch) < MIN_LIST and k > 1:
            lists[-1]["items"] += [item(a) for a in ch]
        else:
            lists.append({"id": f"film{k}", "t": "Фильмы по вашему вкусу" + (f" ({k})" if len(films) > MAX_LIST else ""), "sub": "Полнометражные: сказки, романтика, драмы и комедии, похожие на ваши любимые сериалы и жанры.", "items": [item(a) for a in ch]})
        for a in ch:
            taken.add(a["id"])
    # 3. тематические (сериалы, ОВА, ONA)
    rest = [a for a in pool if a["id"] not in taken]
    buckets: dict[str, list[dict]] = {t[0]: [] for t in THEMES}
    buckets["oth"] = []
    for a in rest:
        g = set(a["genres"])
        for tid, _, cond in THEMES:
            if cond(g):
                buckets[tid].append(a)
                break
        else:
            buckets["oth"].append(a)
    for tid in [t[0] for t in THEMES]:  # слишком маленькие тематические списки уходят в списки по годам
        if len(buckets[tid]) < MIN_LIST:
            buckets["oth"] += buckets[tid]
            buckets[tid] = []
    for tid, title, _ in THEMES:
        b = buckets[tid]
        for k, i in enumerate(range(0, len(b), MAX_LIST), 1):
            ch = b[i:i + MAX_LIST]
            if len(ch) < MIN_LIST and k > 1:
                lists[-1]["items"] += [item(a) for a in ch]
            else:
                lists.append({"id": f"{tid}{k}", "t": title + (f" ({k})" if len(b) > MAX_LIST else ""), "sub": SUBS.get(tid, ""), "items": [item(a) for a in ch]})
    # всё остальное — по годам (старое он закрывает не глядя, поэтому свежее идёт отдельным списком и раньше)
    oth = sorted(buckets["oth"], key=lambda a: -a["rank"])
    eras = [("new", "Остальное похожее: 2015–2026", 2015, 9999), ("old", "Остальное похожее: до 2015", 0, 2014)]
    for eid, title, lo, hi in eras:
        ch = [a for a in oth if lo <= (int(a["on"][:4]) if a.get("on") else 0) <= hi]
        if ch:
            lists.append({"id": eid, "t": title, "sub": "Похожее на ваши любимые, по годам выхода.", "items": [item(a) for a in ch[:MAX_LIST]]})
    lists = [l for l in lists if l["items"]]
    OUT.write_text(json.dumps({"source": "shikimori.io", "fetched": __import__("time").strftime("%Y-%m-%d"), "lists": lists}, ensure_ascii=False, indent=1), encoding="utf-8")
    for l in lists:
        print(f"{l['id']}: {len(l['items'])} {l['t']} | {l['sub']}")
        print("   " + "; ".join(f"{i['ru'][:30]} ({i['year']})" for i in l["items"][:8]))
    print("Всего:", sum(len(l["items"]) for l in lists))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
