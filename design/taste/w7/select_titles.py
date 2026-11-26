#!/usr/bin/env python3
"""Волна 7, шаг 2: из w7/candidates.local.json отобрать и разложить по спискам → w7/titles.json.
Правила: берём ТВ, фильмы, ОВА, ONA и серьёзные спешлы; выкидываем ролики и рекламу (pv, cm), рекапы и обзоры, кроссоверы-«x», мини-аниме,
сборники «Спецвыпуски», слабые ОВА/ONA и спешлы (по оценке Shikimori). Анонсы собраны в отдельный список «ждём выхода».
Внутри списка тайтлы идут по франшизам (порядок: что ближе всего к его оценкам), внутри франшизы — по году.
Запуск: python -X utf8 -I design/taste/w7/select_titles.py"""
import json, re
from pathlib import Path

HERE = Path(__file__).resolve().parent
D = json.loads((HERE / "candidates.local.json").read_text(encoding="utf-8"))
JUNK = re.compile(r"рекап|recap|обзор|реклама|мини-аниме|спецвыпуски|\bx\b|×|\bPV\b|пилотный|перерыв с нуля|re:petit|кабинет|marathon|марафон", re.I)
# франшизы, которые Shikimori склеил с чужим (лишнее из хололайва и т. п.): берём только эти номера
ONLY = {63147}
THEME_BY_SEED = [  # (подстрока названия затравки, тема)
    ("Наруто", "naruto"),
    ("Куроко", "sport"), ("Волейбол", "sport"), ("Блю Лок", "sport"), ("Юри на льду", "sport"),
    ("Тетрадь смерти", "action"), ("Токийский гуль", "action"), ("Ванпанчмен", "action"), ("Магическая битва", "action"), ("Клинок, рассекающий", "action"),
    ("Человек-бензопила", "action"), ("Повар-боец", "action"), ("Дандадан", "action"), ("Созданный в Бездне", "action"), ("Киберпанк", "action"), ("Ребёнок идола", "action"),
    ("Монолог фармацевта", "action"), ("Ванпанч", "action"), ("Поднятие уровня", "action"), ("Адский рай", "action"), ("Гатиакута", "action"), ("Чёрный клевер", "action"), ("Семь смертных", "action"),
]
THEMES = {"naruto": "Наруто и Боруто: сезоны, фильмы и ОВА", "sport": "Спорт: Куроко, Волейбол, Блю Лок", "action": "Сёнэн и экшен: сезоны, фильмы и ОВА",
          "isekai": "Исэкай и фэнтези: сезоны, фильмы и ОВА", "romcom": "Романтика и комедия: сезоны, фильмы и ОВА"}
ISEKAI_WORDS = ["Мастера Меча", "Нет игры", "замечательный мир", "Re:Zero", "безработного", "слизь", "щита", "подземелье", "Не люблю боль", "Врата", "Старик из деревни",
                "Кафе из другого", "Повелитель тьмы", "смартфоном", "гильдии героев", "Восхождение в тени", "Клеватесс", "Необъятный", "Фрирен", "Приговорённый", "читерские",
                "отомэ-игр", "злодейкой", "Ателье", "Безумный азарт", "Бездомный бог", "Повелитель", "Подземелье", "Вайолет", "Сведённые", "Свадьба светлячков", "Молчаливая", "Эта фарфоровая"]


def theme(f) -> str:
    names = " | ".join(s["ru"] for s in f["seeds"])
    for sub, th in THEME_BY_SEED:
        if sub in names:
            return th
    if any(w.lower() in names.lower() for w in ISEKAI_WORDS):
        return "isekai"
    return "romcom"


def keep(i) -> bool:
    k, sc, name = i["kind"], float(i["score"] or 0), i["russian"] or i["name"]
    if i["id"] in ONLY:
        return True
    if i["id"] in (912, 2851):  # Нинку: самостоятельный сериал, к Наруто отношения не имеет
        return False
    if k in ("pv", "cm", "music") or JUNK.search(name) or JUNK.search(i["name"] or ""):
        return False
    if i["status"] == "anons":
        return k in ("tv", "movie", "ova", "ona")
    ep = i["episodes"] or 0
    if k in ("tv", "movie"):
        return True
    if k == "ova":
        return sc >= 6.8
    if k == "ona":
        return 3 <= ep <= 30 and sc >= 7.0
    if k in ("special", "tv_special"):
        return sc >= 7.7
    return False


def tag(i) -> str:
    k = {"tv": "ТВ", "movie": "фильм", "ova": "ОВА", "ona": "ONA", "special": "спецвыпуск", "tv_special": "ТВ-спешл"}[i["kind"]]
    ep = i["episodes"] or 0
    t = k + (f", {ep} эп." if k in ("ТВ", "ONA", "ОВА") and ep > 1 else "")
    if i["status"] == "anons":
        t += ", анонс"
    elif i["status"] == "ongoing":
        t += ", идёт сейчас"
    return t


def row(i):
    on = i["aired_on"] or ""
    return {"id": i["id"], "ru": (i["russian"] or i["name"]).strip(), "orig": (i["name"] or "").strip(), "year": int(on[:4]) if on[:4].isdigit() else None,
            "tag": tag(i), **({"episodes": i["episodes"]} if i["status"] == "released" and (i["episodes"] or 0) > 0 else {})}


NEW_FROM = "2025-01-01"
out = {"new": [], "anons": []}
for key in THEMES:
    out[key] = []
seen = set()
for f in sorted(D, key=lambda f: -max((s["liked"] for s in f["seeds"]), default=0)):
    if any("Гатиакута" in s["ru"] for s in f["seeds"]):  # Shikimori склеил её франшизу с хололайвом: берём только 2-й сезон
        f = {**f, "items": [x for x in f["items"] if x["id"] in ONLY]}
    th = theme(f)
    for i in sorted((x for x in f["items"] if keep(x)), key=lambda x: (x["aired_on"] or "9999")):
        if i["id"] in seen:
            continue
        seen.add(i["id"])
        r = row(i)
        if i["status"] == "anons":
            out["anons"].append((f["seeds"][0]["ru"], r))
        elif (i["aired_on"] or "") >= NEW_FROM or i["status"] == "ongoing":
            out["new"].append((f["seeds"][0]["ru"], r))
        else:
            out[th].append((f["seeds"][0]["ru"], r))

SHORT = {"Re:Zero": "Re:Zero", "Мастера Меча": "Мастера Меча Онлайн", "Может, я встречу": "Данмачи", "О моём перерождении в слизь": "Слизь", "Баскетбол": "Куроко", "Синяя тюрьма": "Блю Лок",
         "Клинок": "Клинок", "Магическая битва": "Магическая битва", "Этот замечательный": "Коносуба", "Реинкарнация безработного": "Реинкарнация безработного", "Восхождение героя щита": "Герой щита",
         "Добро пожаловать": "Класс превосходства", "Не люблю боль": "Не люблю боль", "Повелитель тьмы": "Повелитель тьмы", "Чудачества": "Чудачества любви", "Как воспитать": "Как воспитать героиню"}


def short(name: str) -> str:
    for k, v in SHORT.items():
        if name.startswith(k) or k in name:
            return v
    return re.split(r"[:.,!?—]", name)[0].strip()[:30]


def blocks(theme_keys):
    """Подряд идущие тайтлы одной франшизы (в out они уже сгруппированы по порядку франшиз)."""
    res = []
    for k in theme_keys:
        for seed, r in out[k]:
            if res and res[-1][0] == seed:
                res[-1][1].append(r)
            else:
                res.append((seed, [r]))
    return res


def pack(bl, limit):
    n = -(-sum(len(b[1]) for b in bl) // limit)  # сколько списков нужно
    target = sum(len(b[1]) for b in bl) / n
    groups, cur = [], []
    for b in bl:
        if cur and sum(len(x[1]) for x in cur) + len(b[1]) / 2 > target and len(groups) < n - 1:
            groups.append(cur); cur = []
        cur.append(b)
    groups.append(cur)
    return groups


def mk(lid, title, sub, bl_or_rows, flat=False):
    rows = bl_or_rows if flat else [r for _, rs in bl_or_rows for r in rs]
    return {"id": lid, "t": title, "sub": sub, "items": rows}


lists = []
nb = blocks(["new"])
lists.append(mk("w7-new", "Новые сезоны и фильмы: вышло в 2025–2026", "Продолжения того, что у вас отмечено: уже вышло или идёт сейчас. Новинки отмечайте первыми, чтобы бот знал, что вы посмотрели, а что ещё ждёте.", nb))
ab = blocks(["anons"])
lists.append(mk("w7-anons", "Анонсировано: ждём выхода", "Объявлено, но ещё не вышло: даты бывают плавающими. Если вам это интересно, отметьте «Отложил на потом»: в таблице бота это «в планах», и дальше бот сможет следить за выходом.", ab))
for key, groups_of, name in [("isekai", pack(blocks(["isekai"]), 36), "Исэкай и фэнтези"), ("romcom", pack(blocks(["romcom"]), 40), "Романтика и комедия"),
                             ("action", pack(blocks(["naruto", "action"]), 36), "Сёнэн и экшен"), ("sport", pack(blocks(["sport"]), 40), "Спорт")]:
    for n, g in enumerate(groups_of, 1):
        fr = [short(b[0]) for b in g]
        title = f"{name}: " + ", ".join(fr[:3]) + (" и ещё" if len(fr) > 3 else "")
        lists.append(mk(f"w7-{key}-{n}", title, "Остальные сезоны, фильмы и ОВА франшиз, где у вас уже что-то отмечено. Во франшизе по порядку выхода: " + "; ".join(fr) + ".", g))
tot = sum(len(l["items"]) for l in lists)
if "--dump" in __import__("sys").argv:
    for l in lists:
        print(len(l["items"]), l["id"], l["t"])
    print("всего", tot)
else:
    (HERE / "titles.json").write_text(json.dumps({"source": "shikimori.io", "fetched": "2026-11-26", "lists": lists}, ensure_ascii=False, indent=1), encoding="utf-8")
    print("записано: списков", len(lists), "тайтлов", tot)
