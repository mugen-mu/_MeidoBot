#!/usr/bin/env python3
"""Анкета вкусов, волна 6 «Похожее на любимое»: аниме, похожие на то, что Ihor отметил «в восторге» или «понравилось».

Откуда: данные только публичные, Shikimori https://shikimori.io/api/animes (id = номер MAL).
 1) стадия similar — для каждого любимого тайтла (из data/taste/import-anime.sql: liked 1 или 2) запрос /animes/{id}/similar;
 2) стадия details — карточки любимых (жанры, франшиза) и самых «сошедшихся» кандидатов (жанры, франшиза, оценка);
 3) стадия movies — ещё и популярные фильмы в его жанрах (/animes по жанрам; волна 5 фильмов не брала); 4) стадия build — отбор и раскладка по спискам → w6/titles.json.
Ранг кандидата = число РАЗНЫХ любимых, на которые он похож (сошлось у нескольких — выше), плюс сходство по жанрам и оценка на сайте.
Не берём: уже спрошенное в волнах 1, 3, 5 (и в w7/w8, если их titles.json уже есть), франшизы, где у него что-то отмечено (это волна 7),
красные жанры (ужасы, меха, космос, BL), детское, хентай и эротику, короткие ролики, анонсы, продолжения по названию.
Запуск: python -X utf8 -I design/taste/w6/fetch_titles.py [similar|details|movies|fresh|build|all]
Предел сайта общий на три сессии: пауза ≥ 2 с, при 429 ждём минуту. Кэш w6/titles.cache.json в git не попадает.
"""
import datetime
import json
import re
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

HERE = Path(__file__).resolve().parent
TASTE = HERE.parent
REPO = TASTE.parent.parent
SQL = REPO / "data" / "taste" / "import-anime.sql"
CACHE = HERE / "titles.cache.json"
OUT = HERE / "titles.json"
API = "https://shikimori.io/api/animes"
UA = "MeidoBot/1.0 (personal reminder bot)"  # как в src/anime/sources.ts: без личных данных
PAUSE = 2.2
TODAY = datetime.date.today().isoformat()
KINDS = ("tv", "ona", "ova", "movie")
RED = {14, 18, 29, 33, 28}  # ужасы, меха, космос, яой, сёнен-ай
BANNED = RED | {12, 539, 15}  # плюс хентай, эротика, детское
SEQUEL = [re.compile(p, re.I) for p in [
    r"\b(2nd|3rd|[4-9]th)\s+Season\b", r"\bSeason\s*\d+\b", r"\b(Second|Third|Fourth|Fifth)\s+(Season|Part)\b", r"\bPart\s*\d+\b", r"\bThe Final\b",
    r"\b(II|III|IV|V|VI)\s*$", r"\b(II|III|IV)\s*[:\-!]", r"\s[2-9]$", r"\bS[2-9]\b", r"\bFinal Season\b", r"\bNew Season\b", r"\bFollow-up\b",
    r"\b(Zoku|Kai|Ni|San)\b\s*$", r"\bSpecial\b", r"\bRecap\b", r"\bSummary\b", r"\bPV\b"]]


def log(*a):
    print(*a, file=sys.stderr, flush=True)


def load_cache() -> dict:
    if CACHE.exists():
        return json.loads(CACHE.read_text(encoding="utf-8"))
    return {"similar": {}, "details": {}}


def save_cache(c: dict) -> None:
    CACHE.write_text(json.dumps(c, ensure_ascii=False), encoding="utf-8")


def get(path: str):
    url = API + path
    for attempt in range(8):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": UA})
            with urllib.request.urlopen(req, timeout=30) as r:
                data = json.loads(r.read().decode("utf-8"))
            time.sleep(PAUSE)
            return data
        except urllib.error.HTTPError as e:
            if e.code == 404:
                time.sleep(PAUSE)
                return None
            log(f"  повтор {attempt + 1} {path}: {e}")
            time.sleep(60 if e.code == 429 else 5 + 5 * attempt)
        except Exception as e:
            log(f"  повтор {attempt + 1} {path}: {e}")
            time.sleep(5 + 5 * attempt)
    raise SystemExit("Shikimori не отвечает: " + url)


def sql_rows() -> list[dict]:
    t = SQL.read_text(encoding="utf-8")
    rows = re.findall(r"VALUES \((\d+), '((?:[^']|'')*)', (?:'(?:[^']|'')*'|NULL), '(\w+)', \d+, (-?\d+),", t)
    return [{"id": int(i), "ru": n.replace("''", "'"), "status": s, "liked": int(l)} for i, n, s, l in rows]


def loved() -> list[dict]:
    return [r for r in sql_rows() if r["liked"] >= 1]


def asked_ids() -> set[int]:
    used = {r["id"] for r in sql_rows()}
    for p in [TASTE / "titles.json", TASTE / "w3" / "titles.json", TASTE / "w5" / "titles.json"]:
        used |= {i["id"] for l in json.loads(p.read_text(encoding="utf-8"))["lists"] for i in l["items"]}
    return used


def sibling_ids() -> set[int]:
    """Тайтлы соседних новых волн, если их titles.json уже есть."""
    out: set[int] = set()
    for w in ("w7", "w8"):
        p = TASTE / w / "titles.json"
        if p.exists():
            try:
                out |= {int(i["id"]) for l in json.loads(p.read_text(encoding="utf-8"))["lists"] for i in l["items"]}
            except Exception as e:
                log("не прочитан", p, e)
    return out


def stage_similar() -> None:
    c = load_cache()
    for n, r in enumerate(loved(), 1):
        k = str(r["id"])
        if k in c["similar"]:
            continue
        data = get(f"/{k}/similar") or []
        c["similar"][k] = [{"id": a["id"], "ru": a.get("russian") or "", "orig": a.get("name") or "", "kind": a.get("kind"), "score": a.get("score"),
                            "status": a.get("status"), "ep": a.get("episodes"), "on": a.get("aired_on")} for a in data]
        save_cache(c)
        log(f"similar {n}/{len(loved())} {r['ru'][:30]}: {len(data)}")


def candidates(c: dict) -> dict[int, dict]:
    """Кандидаты из /similar: id → {links: [любимые], short: данные из списка}."""
    asked = asked_ids() | sibling_ids()
    cand: dict[int, dict] = {}
    for lk, lst in c["similar"].items():
        for pos, a in enumerate(lst):
            i = a["id"]
            if i in asked or a["kind"] not in KINDS or a["status"] == "anons" or not a["on"] or a["on"] > TODAY or not (a["ru"] or a["orig"]):
                continue
            try:
                sc = float(a["score"] or 0)
            except ValueError:
                sc = 0
            if sc < 6.9:
                continue
            if a["kind"] == "tv" and a["status"] == "released" and 0 < (a["ep"] or 0) < 4:
                continue
            if any(r.search(a["orig"]) for r in SEQUEL):
                continue
            d = cand.setdefault(i, {"links": [], "pos": [], "short": a})
            d["links"].append(int(lk))
            d["pos"].append(pos)
    for pos, a in enumerate(c.get("movies", [])):
        if a["id"] not in asked:
            cand.setdefault(a["id"], {"links": [], "pos": [pos], "short": a, "movie_pos": pos})
    for pos, a in enumerate(c.get("fresh", [])):
        if a["id"] not in asked and a["id"] not in cand:
            cand[a["id"]] = {"links": [], "pos": [pos], "short": a, "fresh_pos": pos}
    return cand


def prelim_rank(d: dict) -> float:
    return len(d["links"]) * 10 - sum(d["pos"]) / len(d["pos"]) / 10 + float(d["short"]["score"] or 0)


def detail(c: dict, i: int) -> dict | None:
    k = str(i)
    if k not in c["details"]:
        a = get(f"/{i}")
        if a is None:
            c["details"][k] = {"missing": True}
        else:
            c["details"][k] = {"franchise": a.get("franchise") or f"id{i}", "genres": [g["id"] for g in a.get("genres", [])],
                               "genre_names": [g["russian"] or g["name"] for g in a.get("genres", [])],
                               "themes": [g["russian"] or g["name"] for g in a.get("themes", [])] if a.get("themes") else [],
                               "rating": a.get("rating"), "score": a.get("score"), "kind": a.get("kind"), "episodes": a.get("episodes"),
                               "status": a.get("status"), "on": a.get("aired_on"), "ru": a.get("russian"), "orig": a.get("name")}
        save_cache(c)
    return c["details"][k]


MAX_DETAILS = int(next((a.split("=")[1] for a in sys.argv if a.startswith("--max=")), 850))


def stage_details() -> None:
    c = load_cache()
    lv_ids = {r["id"] for r in loved()}
    old: dict[str, str] = {}  # франшизы из кэшей прошлых волн: для отмеченного не из любимых жанры не нужны
    for p in [TASTE / "w3" / "titles.cache.json"]:
        if p.exists():
            old.update({k: v for k, v in json.loads(p.read_text(encoding="utf-8")).items() if isinstance(v, str)})
    for r in sql_rows():
        k = str(r["id"])
        if r["id"] not in lv_ids and k not in c["details"] and k in old:
            c["details"][k] = {"franchise": old[k], "genres": [], "genre_names": [], "themes": [], "partial": True}
    need = [r["id"] for r in sql_rows()]  # франшизы и жанры всех отмеченных
    cand = candidates(c)
    order = sorted(cand, key=lambda i: -prelim_rank(cand[i]))[:MAX_DETAILS]
    log(f"кандидатов {len(cand)}, карточек к загрузке {len(need) + len(order)} (кэш уже есть у {sum(1 for i in need + order if str(i) in c['details'])})")
    for n, i in enumerate(need + order, 1):
        if str(i) not in c["details"]:
            detail(c, i)
            if n % 20 == 0:
                log(f"details {n}/{len(need) + len(order)}")


MOVIE_GENRES = ["22", "4", "10", "8", "36", "23"]  # романтика, комедия, фэнтези, драма, повседневность, школа


def stage_movies() -> None:
    """Дополнительный источник «по жанрам»: популярные фильмы в его жанрах (волна 5 фильмов не брала вовсе). Порядок — популярность по жанрам вперемешку."""
    c = load_cache()
    asked = asked_ids() | sibling_ids()
    streams = []
    for g in MOVIE_GENRES:
        lst = []
        for page in range(1, 5):
            chunk = get(f"/?kind=movie&genre={g}&season=2000_2026&order=popularity&limit=50&page={page}&censored=true") or []
            lst += chunk
            log(f"movies genre {g} page {page}: {len(chunk)}")
            if len(chunk) < 50:
                break
        streams.append(lst)
    seen: set[int] = set()
    merged = []
    for k in range(max(len(x) for x in streams)):
        for lst in streams:
            if k < len(lst) and lst[k]["id"] not in seen:
                a = lst[k]
                seen.add(a["id"])
                if a["id"] in asked or a.get("status") == "anons" or not a.get("aired_on") or a["aired_on"] > TODAY:
                    continue
                try:
                    if float(a.get("score") or 0) < 7.0:
                        continue
                except ValueError:
                    continue
                if any(r.search(a.get("name") or "") for r in SEQUEL):
                    continue
                merged.append({"id": a["id"], "ru": a.get("russian") or "", "orig": a.get("name") or "", "kind": "movie", "score": a.get("score"),
                               "status": a.get("status"), "ep": a.get("episodes"), "on": a.get("aired_on")})
    merged = merged[:int(next((a.split("=")[1] for a in sys.argv if a.startswith("--movies=")), 260))]
    c["movies"] = merged
    save_cache(c)
    log(f"фильмов-кандидатов {len(merged)}; карточки…")
    for n, a in enumerate(merged, 1):
        detail(c, a["id"])
        if n % 20 == 0:
            log(f"movie details {n}/{len(merged)}")


FRESH_GENRES = ["22", "10", "4", "9", "35", "8"]  # романтика, фэнтези, комедия, этти, гарем, драма


def stage_fresh() -> None:
    """Ещё один источник «по жанрам»: свежие (2018–2026) сериалы и ONA в его жанрах, до которых волна 5 не дошла (глубже по популярности)."""
    c = load_cache()
    asked = asked_ids() | sibling_ids()
    streams = []
    for g in FRESH_GENRES:
        lst = []
        for page in range(1, 9):
            chunk = get(f"/?kind=tv,ona&genre={g}&season=2018_2026&order=popularity&limit=50&page={page}&censored=true") or []
            lst += chunk
            log(f"fresh genre {g} page {page}: {len(chunk)}")
            if len(chunk) < 50:
                break
        streams.append(lst)
    seen: set[int] = set()
    merged = []
    for k in range(max(len(x) for x in streams)):
        for lst in streams:
            if k < len(lst) and lst[k]["id"] not in seen:
                a = lst[k]
                seen.add(a["id"])
                if a["id"] in asked or a.get("status") == "anons" or not a.get("aired_on") or a["aired_on"] > TODAY:
                    continue
                try:
                    if float(a.get("score") or 0) < 7.0:
                        continue
                except ValueError:
                    continue
                if any(r.search(a.get("name") or "") for r in SEQUEL):
                    continue
                if a.get("kind") == "tv" and a.get("status") == "released" and 0 < (a.get("episodes") or 0) < 4:
                    continue
                if a.get("kind") == "ona" and a.get("status") == "released" and (a.get("episodes") or 0) < 6:
                    continue
                merged.append({"id": a["id"], "ru": a.get("russian") or "", "orig": a.get("name") or "", "kind": a.get("kind"), "score": a.get("score"),
                               "status": a.get("status"), "ep": a.get("episodes"), "on": a.get("aired_on")})
    merged = merged[:int(next((a.split("=")[1] for a in sys.argv if a.startswith("--fresh=")), 220))]
    c["fresh"] = merged
    save_cache(c)
    log(f"свежих кандидатов {len(merged)}; карточки…")
    for n, a in enumerate(merged, 1):
        detail(c, a["id"])
        if n % 20 == 0:
            log(f"fresh details {n}/{len(merged)}")


def build() -> int:
    c = load_cache()
    rows = sql_rows()
    fr_marked = {c["details"][str(r["id"])]["franchise"] for r in rows if str(r["id"]) in c["details"] and not c["details"][str(r["id"])].get("missing")}
    # франшизы из кэшей прошлых волн (волны 1 и 3): там тоже спрашивали
    fr_asked: set[str] = set()
    for p in [TASTE / "w3" / "titles.cache.json"]:  # плоский словарь «номер → франшиза»
        if p.exists():
            fr_asked |= {v for v in json.loads(p.read_text(encoding="utf-8")).values() if isinstance(v, str)}
    lv = loved()
    # профиль вкуса: вес жанров по любимым (в восторге 2, понравилось 1)
    prof: dict[int, float] = {}
    for r in lv:
        for g in c["details"].get(str(r["id"]), {}).get("genres", []):
            prof[g] = prof.get(g, 0) + (2 if r["liked"] == 2 else 1)
    tot = sum(prof.values()) or 1
    cand = candidates(c)
    out = []
    for i, d in cand.items():
        dt = c["details"].get(str(i))
        if not dt or dt.get("missing"):
            continue
        gs = set(dt["genres"])
        if gs & BANNED or dt["franchise"] in fr_marked or dt["franchise"] in fr_asked:
            continue
        if dt.get("rating") == "rx":
            continue
        fit = sum(prof.get(g, 0) for g in gs) / (tot * max(1, len(gs)) ** 0.5)
        try:
            sc = float(dt["score"] or 0)
        except ValueError:
            sc = 0
        mp = d.get("movie_pos") if d.get("movie_pos") is not None else d.get("fresh_pos")
        rank = len(set(d["links"])) * 10 + fit * 20 + (sc - 7) + (max(0.0, 4 - mp / 25) if mp is not None else 0)
        out.append({"id": i, "links": sorted(set(d["links"])), "n": len(set(d["links"])), "rank": round(rank, 2), "fit": round(fit, 3), "movie_pos": mp, **{k: dt[k] for k in ("franchise", "genres", "genre_names", "themes", "kind", "episodes", "status", "on", "ru", "orig")}, "score": sc})
    # одна франшиза — один раз (остаётся самый высокий ранг)
    best: dict[str, dict] = {}
    for a in sorted(out, key=lambda x: -x["rank"]):
        best.setdefault(a["franchise"], a)
    pool = sorted(best.values(), key=lambda x: -x["rank"])
    (HERE / "pool.json").write_text(json.dumps({"loved": lv, "pool": pool}, ensure_ascii=False, indent=1), encoding="utf-8")
    log(f"кандидатов в пуле: {len(pool)} (≥3 любимых: {sum(1 for a in pool if a['n'] >= 3)}, 2: {sum(1 for a in pool if a['n'] == 2)}, 1: {sum(1 for a in pool if a['n'] == 1)})")
    return 0


if __name__ == "__main__":
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
        sys.stderr.reconfigure(encoding="utf-8")
    stage = next((a for a in sys.argv[1:] if not a.startswith("--")), "all")
    if stage in ("similar", "all"):
        stage_similar()
    if stage in ("details", "all"):
        stage_details()
    if stage in ("movies", "all"):
        stage_movies()
    if stage in ("fresh", "all"):
        stage_fresh()
    if stage in ("build", "all"):
        raise SystemExit(build())
