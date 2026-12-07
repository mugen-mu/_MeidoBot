-- Meido: ежемесячное дело бота «Сделать копию базы бота» убрано (решение владельца 2026-12-07: копии делает расписание Windows на ПК, `MeidoBot - backup`).
-- Бот больше такое дело не заводит (src/chores.ts). Эта миграция закрывает только то, что уже лежит ОТКРЫТЫМ: обычные срабатывания дела с ТОЧНЫМ названием
-- «Сделать копию базы бота», которое завёл сам бот (source = 'menu'), без правила повтора. Закрытие — как кнопка «Отменить» (состояние cancelled), а не стирание:
-- выполненные, пропущенные и сработавшие записи не трогаются, строки остаются. Чужие дела, повторяющиеся дела и дела с другим названием не затрагиваются.
-- Повторный запуск безвреден (открытых не останется).
UPDATE items
   SET archived_at = CAST(strftime('%s', 'now') AS INTEGER) * 1000
 WHERE title = 'Сделать копию базы бота'
   AND source = 'menu'
   AND archived_at IS NULL
   AND NOT EXISTS (SELECT 1 FROM rules r WHERE r.item_id = items.id)
   AND EXISTS (SELECT 1 FROM occurrences o WHERE o.item_id = items.id AND o.kind = 'main' AND o.state IN ('draft', 'planned', 'fired', 'snoozed', 'overdue'));

UPDATE occurrences
   SET state = 'cancelled',
       closed_at = CAST(strftime('%s', 'now') AS INTEGER) * 1000,
       closed_reason = 'cancel',
       next_fire_at = NULL,
       lock_until = NULL,
       lock_token = NULL
 WHERE kind = 'main'
   AND state IN ('draft', 'planned', 'fired', 'snoozed', 'overdue')
   AND item_id IN (
     SELECT i.id FROM items i
      WHERE i.title = 'Сделать копию базы бота'
        AND i.source = 'menu'
        AND NOT EXISTS (SELECT 1 FROM rules r WHERE r.item_id = i.id)
   );
