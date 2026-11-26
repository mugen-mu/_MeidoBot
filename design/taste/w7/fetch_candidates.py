#!/usr/bin/env python3
"""Волна 7 анкеты вкусов: «Продолжения, фильмы и ОВА его франшиз». Шаг 1: собрать кандидатов.
Затравка: тайтлы из data/taste/import-anime.sql (уже в боевой базе) со статусом «смотрел / смотрю / в планах» и оценкой не ниже 0
(брошенные и «так себе / не зашло» не берём). По каждой франшизе Shikimori отдаёт все связанные части; уже спрошенное (волны 1, 3, 5) и всё из SQL выкидывается.
Результат: w7/candidates.local.json (сырой список, кэш запросов w7/cache.local.json в git не попадает: по затравкам видно личные вкусы, поэтому файлы *.local.json). Запросы к Shikimori только публичные.
Запуск: python -X utf8 -I design/taste/w7/fetch_candidates.py [--sql путь]"""
import json, re, sys, time, urllib.parse, urllib.request
from pathlib import Path

HERE = Path(__file__).resolve().parent
TASTE = HERE.parent
API = "https://shikimori.io/api/animes"
UA = "MeidoBot/1.0 (personal reminder bot)"
PAUSE = 2.1  # у трёх сессий общий предел ~90 запросов в минуту
CACHE = HERE / "cache.local.json"
C = json.loads(CACHE.read_text(encoding="utf-8")) if CACHE.exists() else {"fr": {}, "info": {}}


def get(url: str):
    for attempt in range(8):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": UA})
            with urllib.request.urlopen(req, timeout=30) as r:
                data = json.loads(r.read().decode("utf-8"))
            time.sleep(PAUSE)
            return data
        except Exception as e:
            print(f"  повтор {attempt + 1}: {e}", file=sys.stderr, flush=True)
            time.sleep(60 if "429" in str(e) else 4 + 4 * attempt)
    raise SystemExit("Shikimori не отвечает: " + url)


def save():
    CACHE.write_text(json.dumps(C, ensure_ascii=False), encoding="utf-8")


def main() -> int:
    sys.stdout.reconfigure(encoding="utf-8")
    args = sys.argv[1:]
    sql = Path(args[args.index("--sql") + 1]) if "--sql" in args else Path("D:/_MeidoBot/data/taste/import-anime.sql")
    t = sql.read_text(encoding="utf-8")
    rows = re.findall(r"VALUES \((\d+), '((?:[^']|'')*)', (?:'(?:[^']|'')*'|NULL), '(\w+)', (\d), (-?\d), ", t)
    all_sql = {int(r[0]) for r in rows}
    seeds = {int(r[0]): (r[1].replace("''", "'"), r[2], int(r[4])) for r in rows if r[2] in ("done", "watching", "planned") and int(r[4]) >= 0}
    asked = set(all_sql)
    for p in [TASTE / "titles.json", TASTE / "w3" / "titles.json", TASTE / "w5" / "titles.json"]:
        asked |= {i["id"] for l in json.loads(p.read_text(encoding="utf-8"))["lists"] for i in l["items"]}
    print(f"затравок: {len(seeds)}; уже спрошено/в базе: {len(asked)}", flush=True)
    covered: dict[int, int] = {}  # id узла -> номер затравки франшизы
    franchises = []  # {seeds: [...], nodes: [ids]}
    for sid in sorted(seeds):
        if sid in covered:
            franchises[covered[sid]]["seeds"].append(sid)
            continue
        k = str(sid)
        if k not in C["fr"]:
            C["fr"][k] = get(f"{API}/{sid}/franchise")["nodes"]
            save()
        nodes = [n["id"] for n in C["fr"][k]]
        franchises.append({"seeds": [sid], "nodes": nodes})
        for n in nodes:
            covered.setdefault(n, len(franchises) - 1)
        print(f"франшиза затравки {sid} ({seeds[sid][0]}): {len(nodes)} частей", flush=True)
    need = sorted({n for f in franchises for n in f["nodes"] if n not in asked and str(n) not in C["info"]})
    print("карточек к загрузке:", len(need), flush=True)
    for i in range(0, len(need), 50):
        chunk = need[i:i + 50]
        for a in get(f"{API}?" + urllib.parse.urlencode({"ids": ",".join(map(str, chunk)), "limit": 50, "censored": "true"})):
            C["info"][str(a["id"])] = {k: a.get(k) for k in ("id", "name", "russian", "kind", "status", "episodes", "aired_on", "released_on", "score")}
        for n in chunk:  # не вернулись (например, 18+): помечаем
            C["info"].setdefault(str(n), None)
        save()
    out = []
    for f in franchises:
        items = [C["info"][str(n)] for n in f["nodes"] if n not in asked and C["info"].get(str(n))]
        out.append({"seeds": [{"id": s, "ru": seeds[s][0], "status": seeds[s][1], "liked": seeds[s][2]} for s in f["seeds"]], "items": items})
    (HERE / "candidates.local.json").write_text(json.dumps(out, ensure_ascii=False, indent=1), encoding="utf-8")
    print("франшиз:", len(out), "; кандидатов:", sum(len(f["items"]) for f in out))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
