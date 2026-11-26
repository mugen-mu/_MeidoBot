#!/usr/bin/env python3
"""Анкета вкусов, волна 8 «Свежее и то, что идёт сейчас»: тайтлы 2024–2026 сезон за сезоном и онгоинги, которых ещё не спрашивали.

Что делает:
  1. AniLibria (публичный каталог, без входа): какие тайтлы 2023–2026 реально выходят на русской озвучке (id = MAL), их сезон, жанры
     и число добавивших в списки (≈ популярность среди русскоязычных зрителей). У Shikimori у новых тайтлов жанры пустые, поэтому жанры берём отсюда.
  2. Shikimori: карточка тайтла (название по-русски, оригинал, франшиза).
  3. Выкидывает уже спрошенное (волны 1, 3, 5, номера из SQL загрузки, а также w6/w7, если их titles.json уже есть) и франшизы, где что-то уже было
     (их продолжения — волна 7); продолжения внутри сезонных списков тоже не берёт; пишет design/taste/w8/titles.json.
Списки: «Идёт сейчас» (первым), потом сезоны от новых к старым (только любимые жанры: романтика, школа, фэнтези и исэкай, этти и гарем, комедия),
в конце небольшой список громких хитов 2024–2026 из остальных жанров. Красные линии (ужасы, меха) не берутся.

Запуск: python -X utf8 -I design/taste/w8/fetch_titles.py [--sql D:/_MeidoBot/data/taste/import-anime.sql] [--refetch]
Кэш (AniLibria, карточки, франшизы) лежит в w8/pool.local.json (в git не попадает: *.local.*); повторный запуск идёт почти без сети.
Пауза ≥ 2 с между запросами (общий предел трёх сессий у Shikimori ≈ 90 запросов в минуту), при 429 — минута и повтор. Личного здесь нет.
"""
import datetime
import json
import re
import sys
import time
import urllib.parse
import urllib.request
from pathlib import Path

HERE = Path(__file__).resolve().parent
TASTE = HERE.parent
OUT = HERE / "titles.json"
CACHE = HERE / "pool.local.json"
API = "https://shikimori.io/api/animes"
AL_API = "https://anilibria.top/api/v1/anime/catalog/releases"
UA = "MeidoBot/1.0 (personal reminder bot)"
PAUSE = 2.0
TODAY = datetime.date.today().isoformat()
USED_PAGES = [TASTE / "titles.json", TASTE / "w3" / "titles.json", TASTE / "w5" / "titles.json"]
SIBLINGS = [TASTE / "w6" / "titles.json", TASTE / "w7" / "titles.json"]  # соседние волны: пересечений быть не должно

RED_RU = {"Ужасы", "Меха", "BL"}
EN_RU = {"Romance": "Романтика", "Comedy": "Комедия", "Fantasy": "Фэнтези", "Ecchi": "Этти", "Harem": "Гарем", "Isekai": "Исекай", "School": "Школа",
         "Horror": "Ужасы", "Mecha": "Меха", "Boys' Love": "BL", "Maids": "Горничные"}
SEASON_VOICED_RANK = 45  # место в сезоне по популярности (AniList), с которого тайтл считаем озвученным
NOW_VOICED_RANK = 40
FAV_RU = {"Романтика", "Школа", "Фэнтези", "Комедия", "Исекай", "Гарем", "Этти", "Горничные"}
SEASON_RU = {"winter": "Зима", "spring": "Весна", "summer": "Лето", "autumn": "Осень"}
SEASON_ORDER = {"winter": 1, "spring": 2, "summer": 3, "autumn": 4}
PER_SEASON = 22
NOW_MAX = 35
HITS_MAX = 25
MIN_LIST = 14
SEQUEL = [
    r"\b(2nd|3rd|[4-9]th)\s+Season\b", r"\bSeason\s*\d+\b", r"\b(Second|Third|Fourth|Fifth)\s+(Season|Part)\b", r"\bPart\s*\d+\b", r"\bThe Final\b",
    r"\b(II|III|IV|V|VI)\s*$", r"\b(II|III|IV)\s*[:\-!]", r"\s[2-9]$", r"\bS[2-9]\b", r"\bFinal Season\b", r"\bNew Season\b", r"\bFollow-up\b",
    r"\b(Zoku|Kai|Ni|San)\b\s*$", r"\bSpecial\b", r"\bRecap\b", r"\bMovie\b", r"\b(2nd|3rd)\s+Cour\b", r"\bCour\s*\d+\b",
]
SEQ_RE = [re.compile(p, re.I) for p in SEQUEL]


def http(url: str):
    for attempt in range(6):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": UA})
            with urllib.request.urlopen(req, timeout=30) as r:
                data = json.loads(r.read().decode("utf-8"))
            time.sleep(PAUSE)
            return data
        except Exception as e:
            wait = 62 if "429" in str(e) else 3 + 4 * attempt
            print(f"  повтор {attempt + 1}: {e} (жду {wait} с)", file=sys.stderr, flush=True)
            time.sleep(wait)
    raise SystemExit("не отвечает: " + url)


def load_cache() -> dict:
    return json.loads(CACHE.read_text(encoding="utf-8")) if CACHE.exists() and "--refetch" not in sys.argv else {}


def save(c: dict) -> None:
    CACHE.write_text(json.dumps(c, ensure_ascii=False), encoding="utf-8")


def anilibria(c: dict) -> dict:
    """mal_id -> описание: всё, что AniLibria озвучивает из 2023–2026 (2023 — только идущее сейчас): сезон, жанры, популярность."""
    if "al2" not in c:
        al = {}
        for y0, y1 in ((2024, 2026), (2023, 2023)):
            page = 1
            while True:
                q = urllib.parse.urlencode({"f[years][from_year]": y0, "f[years][to_year]": y1, "limit": 50, "page": page})
                d = http(f"{AL_API}?{q}")
                for r in d["data"]:
                    mal = (r.get("mal") or {}).get("id")
                    if mal and (y0 != 2023 or r.get("is_ongoing")):
                        al[str(mal)] = {"year": r["year"], "season": (r.get("season") or {}).get("value"), "ongoing": bool(r.get("is_ongoing")),
                                        "name": r["name"]["main"], "type": r["type"]["value"], "genres": [g["name"] for g in r.get("genres", [])],
                                        "pop": sum(r.get("added_in_" + k + "_collection", 0) or 0 for k in ("planned", "watched", "watching", "postponed", "abandoned"))}
                if page >= d["meta"]["pagination"]["total_pages"]:
                    break
                page += 1
        c["al2"] = al
        save(c)
    return c["al2"]


ANL_Q = ("query($p:Int,$s:MediaSeason,$y:Int,$st:MediaStatus){Page(page:$p,perPage:50){pageInfo{hasNextPage}"
         "media(season:$s,seasonYear:$y,status:$st,type:ANIME,format_in:[TV,ONA],sort:POPULARITY_DESC,isAdult:false)"
         "{idMal genres tags{name rank} popularity status episodes format season seasonYear title{romaji}}}}")


def anl_post(vars_: dict) -> dict:
    body = json.dumps({"query": ANL_Q, "variables": vars_}).encode("utf-8")
    for attempt in range(6):
        try:
            req = urllib.request.Request("https://graphql.anilist.co", data=body, headers={"User-Agent": UA, "Content-Type": "application/json", "Accept": "application/json"})
            with urllib.request.urlopen(req, timeout=30) as r:
                d = json.loads(r.read().decode("utf-8"))
            time.sleep(1.5)
            return d["data"]["Page"]
        except Exception as e:
            wait = 62 if "429" in str(e) else 3 + 4 * attempt
            print(f"  повтор AniList {attempt + 1}: {e} (жду {wait} с)", file=sys.stderr, flush=True)
            time.sleep(wait)
    raise SystemExit("AniList не отвечает")


def anilist(c: dict) -> dict:
    """mal_id -> {genres, tags, pop, season, year, status, rank}: топ-150 по популярности за каждый сезон 2024–2026 и топ-150 идущих сейчас (AniList, жанры и теги точнее Shikimori)."""
    if "anl" not in c:
        out: dict = {}
        jobs = [({"s": s, "y": y}, f"{y}_{s}") for y in (2024, 2025, 2026) for s in ("WINTER", "SPRING", "SUMMER", "FALL")] + [({"st": "RELEASING"}, "now")]
        for v, key in jobs:
            rank = 0
            for page in (1, 2, 3):
                d = anl_post({**v, "p": page})
                for m in d["media"]:
                    rank += 1
                    if not m["idMal"] or str(m["idMal"]) in out and key != "now":
                        continue
                    e = out.setdefault(str(m["idMal"]), {"genres": m["genres"], "tags": [t["name"] for t in m["tags"] if t["rank"] >= 50], "pop": m["popularity"],
                                                          "season": (m["season"] or "").lower(), "year": m["seasonYear"], "status": m["status"], "eps": m["episodes"],
                                                          "format": m["format"], "title": m["title"]["romaji"], "ranks": {}})
                    e["ranks"][key] = rank
                if not d["pageInfo"]["hasNextPage"]:
                    break
            print("AniList", key, rank, flush=True)
        c["anl"] = out
        save(c)
    return c["anl"]


def card(c: dict, i: int) -> dict:
    cards = c.setdefault("cards", {})
    k = str(i)
    if k not in cards:
        d = http(f"{API}/{i}")
        cards[k] = {"id": i, "franchise": d.get("franchise") or f"id{i}", "ru": (d.get("russian") or "").strip(), "orig": (d.get("name") or "").strip(),
                    "status": d.get("status"), "aired_on": d.get("aired_on") or "", "kind": d.get("kind"), "episodes": d.get("episodes") or 0,
                    "rating": d.get("rating")}
        if len(cards) % 20 == 0:
            save(c)
    return cards[k]


def main() -> int:
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
        sys.stderr.reconfigure(encoding="utf-8")
    args = sys.argv[1:]
    sql = Path(args[args.index("--sql") + 1]) if "--sql" in args else None
    c = load_cache()
    al = anilibria(c)
    print("AniLibria 2023–2026 (id MAL):", len(al), flush=True)

    used: set[int] = set()
    for page in USED_PAGES + [p for p in SIBLINGS if p.exists()]:
        used |= {i["id"] for l in json.loads(page.read_text(encoding="utf-8"))["lists"] for i in l["items"]}
    if sql and sql.exists():
        used |= {int(m) for m in re.findall(r"VALUES \((\d+),", sql.read_text(encoding="utf-8"))}
    print("уже спрошено/загружено/у соседей:", len(used), flush=True)
    old_fr: dict = {}
    for p in (TASTE / "w3" / "titles.cache.json", TASTE / "w5" / "titles.cache.json", TASTE / "titles.cache.json"):
        if p.exists():
            old_fr.update(json.loads(p.read_text(encoding="utf-8")))
    frs: set[str] = {old_fr[str(i)] for i in used if str(i) in old_fr}  # франшизы спрошенного из кэшей старых волн
    fr_checked = c.setdefault("fr_checked", {})  # франшиза -> есть ли в ней спрошенное (недостающее добираем списком франшизы)

    def fr_used(cd: dict) -> bool:
        f = cd["franchise"]
        if f in frs:
            return True
        if f.startswith("id"):
            return False
        if f not in fr_checked:
            nodes = http(f"{API}/{cd['id']}/franchise")["nodes"]
            fr_checked[f] = any(n["id"] in used for n in nodes)
            save(c)
        return fr_checked[f]

    # единое описание тайтла: AniLibria (озвучка, сезон, жанры) + AniList (жанры, теги, популярность, сезон; у Shikimori для новых тайтлов жанры пустые)
    anl = anilist(c)
    uni: dict = {}
    for k, a in al.items():
        uni[k] = {"year": a["year"], "season": {"autumn": "autumn"}.get(a["season"], a["season"]), "ongoing": a["ongoing"], "genres": set(a["genres"]), "type": a["type"],
                  "pop": a["pop"] * 15, "voiced": True}
    for k, m in anl.items():
        e = uni.setdefault(k, {"year": m["year"], "season": "", "ongoing": False, "genres": set(), "type": "TV" if m["format"] == "TV" else "ONA", "pop": 0, "voiced": False})
        e["genres"] |= {EN_RU[g] for g in m["genres"] + m["tags"] if g in EN_RU}
        e["pop"] = max(e["pop"], m["pop"])
        if m["season"]:
            e["season"] = "autumn" if m["season"] == "fall" else m["season"]
            e["year"] = m["year"]
        if m["status"] == "RELEASING":
            e["ongoing"] = True
        rk = m["ranks"]
        if any(v <= SEASON_VOICED_RANK for kk, v in rk.items() if kk != "now") or rk.get("now", 999) <= NOW_VOICED_RANK:
            e["voiced"] = True  # громкие тайтлы озвучивают и другие студии (AnimeVost, AniDub), даже если AniLibria их не взяла

    cand = []  # (mal id, описание, карточка Shikimori), по убыванию популярности
    for k, a in sorted(uni.items(), key=lambda kv: -kv[1]["pop"]):
        i = int(k)
        if i in used or a["type"] not in ("TV", "ONA") or RED_RU & a["genres"] or not a["voiced"]:
            continue
        if not ((a["year"] or 0) >= 2024 or a["ongoing"]):
            continue
        cd = card(c, i)
        on = cd["aired_on"]
        if not on or on > TODAY or cd["rating"] == "rx" or not (cd["ru"] or cd["orig"]):
            continue
        if cd["kind"] == "tv" and cd["status"] == "released" and 0 < cd["episodes"] < 4:
            continue
        if fr_used(cd):
            continue
        cand.append((i, a, cd))
    save(c)
    print("кандидатов (не спрошено, франшиза не отмечена):", len(cand), flush=True)

    def is_seq(cd: dict) -> bool:
        return any(r.search(cd["orig"]) for r in SEQ_RE)

    def item(i: int, cd: dict, tag: str = "") -> dict:
        on = cd["aired_on"]
        out = {"id": i, "ru": cd["ru"] or cd["orig"], "orig": cd["orig"], "year": int(on[:4]) if on[:4].isdigit() else None}
        t = [x for x in ["ONA" if cd["kind"] == "ona" else "", tag] if x]
        if t:
            out["tag"] = ", ".join(t)
        return out

    lists = []
    taken: set[int] = set()
    fr_taken: set[str] = set()

    # 1) «Идёт сейчас»: всё, что AniLibria сейчас выпускает (включая продолжения), по популярности; жанры любые, кроме красных линий
    now = [(i, a, cd) for i, a, cd in cand if a["ongoing"]][:NOW_MAX]
    for i, a, cd in now:
        taken.add(i)
    lists.append({"id": "now", "t": "Идёт сейчас (осень 2026 и ещё выходящее)", "sub": "Что выходит прямо сейчас на русской озвучке, без того, что вы уже отмечали. Смотрите: нажмите «Смотрю сейчас», бот будет следить за выходом серий и сообщит, когда вышла новая в озвучке.",
                  "items": [item(i, cd, "идёт сейчас" + (", продолжение" if is_seq(cd) else "")) for i, a, cd in now]})
    print("now:", len(now), flush=True)

    # 2) сезоны: первый сезон франшизы занимает её (от старых к новым), продолжения в сезонных списках не показываются
    by_season: dict = {}
    for i, a, cd in cand:
        if i in taken or is_seq(cd):
            continue
        by_season.setdefault((a["year"], a["season"]), []).append((i, a, cd))
    keys = sorted([k for k in by_season if k[0] >= 2024 and k[1] in SEASON_ORDER and not (k[0] == 2026 and k[1] == "autumn")],
                  key=lambda k: (k[0], SEASON_ORDER[k[1]]))
    sel_by: dict = {}
    for k in keys:
        sel = []
        for i, a, cd in by_season[k]:
            if cd["franchise"] in fr_taken or not FAV_RU & a["genres"]:
                continue
            sel.append((i, a, cd))
            fr_taken.add(cd["franchise"])
            if len(sel) >= PER_SEASON:
                break
        sel_by[k] = sel
        taken.update(i for i, _, _ in sel)
    # соседние сезоны склеиваются, пока в списке меньше MIN_LIST тайтлов (списки по 14–40 строк, а не по 1–5)
    groups: list = []
    cur: list = []
    for k in keys:
        cur.append(k)
        if sum(len(sel_by[x]) for x in cur) >= MIN_LIST:
            groups.append(cur)
            cur = []
    if cur:
        if groups and sum(len(sel_by[x]) for x in cur) < MIN_LIST // 2:
            groups[-1] += cur
        else:
            groups.append(cur)

    def label(g: list) -> str:
        (y1, s1), (y2, s2) = g[0], g[-1]
        if len(g) == 1:
            return f"{SEASON_RU[s1]} {y1}"
        if y1 == y2:
            return f"{SEASON_RU[s1]}–{SEASON_RU[s2].lower()} {y1}"
        return f"{SEASON_RU[s1]} {y1} – {SEASON_RU[s2].lower()} {y2}"

    for g in reversed(groups):
        lists.append({"id": f"s-{g[0][0]}{g[0][1]}-{g[-1][0]}{g[-1][1]}", "t": f"{label(g)}: любимые жанры",
                      "sub": "Романтика и школа, фэнтези и исэкай, этти и гарем, комедия: только то, что выходило на русской озвучке. Продолжения не показаны.",
                      "items": [item(i, cd) for k in g for i, a, cd in sel_by[k]]})
        print(label(g), sum(len(sel_by[x]) for x in g), flush=True)

    # 3) громкие хиты 2024–2026 из остальных жанров: самые популярные из оставшегося
    hits = []
    for i, a, cd in cand:
        if i in taken or is_seq(cd) or cd["franchise"] in fr_taken or a["year"] < 2024:
            continue
        hits.append((i, a, cd))
        fr_taken.add(cd["franchise"])
        if len(hits) >= HITS_MAX:
            break
    lists.append({"id": "hits", "t": "Громкие хиты 2024–2026 из остальных жанров",
                  "sub": "Экшен, драма, детектив и всё, что у зрителей в России набрало больше всего отметок. Незнакомое можно быстро пролистать.",
                  "items": [item(i, cd) for i, a, cd in hits]})
    print("hits:", len(hits), flush=True)
    save(c)

    OUT.write_text(json.dumps({"source": "shikimori.io + anilibria.top (озвучка)", "fetched": time.strftime("%Y-%m-%d"), "lists": lists}, ensure_ascii=False, indent=1), encoding="utf-8")
    for l in lists:
        print(f"{l['id']}: {len(l['items'])}  {l['t']}")
        print("   " + "; ".join(f"{i['ru'][:30]} ({i['year']})" for i in l["items"][:10]))
    print("Всего:", sum(len(l["items"]) for l in lists))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
