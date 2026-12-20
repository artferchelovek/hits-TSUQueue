# Дизайн-система

Статус: направления согласованы с автором (обсуждение от 2026-12-10): M3-токены через Material Theme Builder, шрифт Inter со шкалой M3, иконки Material Symbols, светлая и тёмная темы. Seed-цвет — синий ТГУ. HTML-мокапы утверждены автором (2026-12-10), лежат — в docs/mockups/; финальные значения экспортируются из Theme Builder при реализации и версонируются в репозитории.

## Палитра (Material 3)
- Источник: Material Theme Builder (m3.material.io/theme-builder), seed **#0072BC** — фирменный синий с tsu.ru. Если в брендбуке ТГУ другой HEX — заменить seed, структура остаётся.
- Экспорт: light и dark схемы в CSS custom properties (`--md-sys-color-*`) в `frontend/src/styles/tokens.css`; тема переключается атрибутом `[data-theme='dark']`. Единый источник — JSON-экспорт Theme Builder.
- Использовать только semantic-токены (primary, on-primary, primary-container, secondary-container, surface, error...), не сырые HEX в компонентах.
- Контроль контраста: AA минимум для текста (проверять пары on-*/… в обеих темах).

## Типографика (Inter, шкала M3)
Inter variable (кириллица полная). Стили — по шкале Material 3:

| Стиль | Размер / интерлиньяж | Начертание |
|---|---|---|
| display-large / medium / small | 57/64, 45/52, 36/44 | 400 |
| headline-large / medium / small | 32/40, 28/36, 24/32 | 400 |
| title-large / medium / small | 22/28, 16/24, 14/20 | 500 (large 400) |
| body-large / medium / small | 16/24, 14/20, 12/16 | 400 |
| label-large / medium / small | 14/20, 12/16, 11/16 | 500 |

Отображение в Inter, не Roboto. Базовый стиль body-medium; крупные цифры позиции — display/headline.

## Иконки
Material Symbols (variable font), набор **Outlined**. Ось `FILL` переключается для активных состояний (выбранный таб, активная кнопка) без второго шрифта. Размеры 20/24 px, интерактивные цели ≥ 48 px.

## Статусы записи (предложение для макетов)
| Статус | M3-пара | Смысл |
|---|---|---|
| waiting | secondary-container / on-secondary-container | нейтральное ожидание |
| called | primary-container / on-primary-container | внимание: вас вызвали |
| in_progress | tertiary-container / on-tertiary-container | идёт приём |
| completed | surface-variant + outline | завершено |
| no_show | error-container / on-error-container | неявка |
| cancelled / подвешенная | neutral-variant | неактивно |

Обмен (pending) — outline + иконка swap; подтверждённые диалоги предупреждений (неявки при завершении) — error-акценты.

## Доступность
- Контраст текста AA (4.5:1), крупного текста и иконок — 3:1, в обеих темах.
- Сенсорные цели ≥ 48×48 px; фокус-кольца видимы (primary).
- Статусы различаются не только цветом (иконка/текст: «вызван», «на сдаче»).
- Тёмная тема — по `prefers-color-scheme` с ручным переключателем.
