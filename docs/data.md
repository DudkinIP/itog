# ERD · Данные «Итога»

Диаграмма показывает сущности приложения. В локальной SQLite сплошные связи с пользователем обеспечивают внешние ключи. Пунктир показывает связи по идентификатору и вложенные объекты. В Production приложение использует [физическую модель Upstash Redis](redis.md). Там связи поддерживает код сервера.

```mermaid
erDiagram
    USERS ||--o{ SESSIONS : owns
    USERS ||--o{ MEETINGS : saves
    MEETINGS ||..o{ TASK : contains
    USERS o|..o{ ENTRY : consumes
    USERS ||..o{ REQUEST : submits
    BUDGET ||..o{ ENTRY : records
    BUDGET ||..o{ REQUEST : tracks
    BUDGET ||..o{ GRANT : includes
    USERS o|..o{ GRANT : receives
    GRANT {
        string id
        string who
        boolean shared
        int amount
        int until
    }
    USERS {
        string id PK
        string salt
        string password_hash
        string version
    }
    SESSIONS {
        string token_hash PK
        string user_id FK
        string email
        string version
        int expires
    }
    MEETINGS {
        int id PK
        string user_id FK
        int created_at
        json meta
        json summary
        json tasks
    }
    TASK {
        string action
        string owner
        string deadline
        string quote
        boolean done
    }
    TEMPORARY {
        string key PK
        string value
        int expires
    }
    BUDGET {
        int id PK
        boolean enabled
        boolean guests
        json entries
        json requests
        json grants
    }
    ENTRY {
        string id
        string who
        int at
        int amount
        boolean reserved
        boolean success
        int tokens
    }
    REQUEST {
        string id
        string kind
        boolean used
        string who
        int chat
        int until
        string decision
    }
```

| Содержимое | Локально | На Vercel |
| --- | --- | --- |
| Аккаунт, сессия | `.accounts.sqlite` — users, sessions | `user:<id>`, `session:<hash>` |
| Последние 20 встреч | meetings, задачи внутри JSON | Список `history:<id>` |
| Коды, счётчики, ссылки | temporary с истечением срока | Ключи с TTL, включая `bot:<ticket>` |
| Бюджет и заявки | `.quota.sqlite` — строка budget с JSON в data | Документ `itog:budget:v1` |
| Журнал событий | temporary, отдельная запись на событие | Упорядоченное множество `itog:events:v1` |
| Порог записи | temporary, срок 3650 дней | Строка `itog:log-level` без TTL |

У гостя запись расхода содержит хеш IP вместо идентификатора аккаунта. Удаление встречи не удаляет расходы. Смена пароля меняет версию аккаунта и делает старые сессии недействительными. Права владельца проверяются по настройке сервера, отдельной таблицы ролей нет.

Исходники — [SQLite](../database.js), [Redis](../storage.js), [журнал бюджета](../ledger.js), [заявки](../telegram.js).
