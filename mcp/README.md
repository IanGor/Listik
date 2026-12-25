# listik-mcp-server

MCP-сервер (stdio) и CLI для работы с зашифрованным документом Listik напрямую через sync-сервер — как полноценное «устройство» Listik.

- Переиспользует модель (`src/model/*`), сериализацию (`src/persist/serialize.ts`) и E2EE-протокол (`src/sync/*`).
- Ветки с `#secret` **доступны** для чтения и поиска (не скрываются).
- Удаление работает **только через корзину** (`TRASH`), без физического удаления; удалённые записи восстанавливаются через `listik_restore_node` / `listik-cli restore`.
- Локальный кэш расшифрованного состояния хранится в `~/.cache/listik-mcp/` с правами `0600` (чтобы не запускать Argon2id на каждый вызов).

## Сборка

```sh
cd mcp
npm ci
npm run build
```

После сборки доступны два исполняемых файла:
- `mcp/dist/mcp.js` (`listik-mcp`) — MCP-сервер по stdio
- `mcp/dist/cli.js` (`listik-cli`) — CLI

## Настройка подключения

Через интерактивный вход (сохраняет `~/.config/listik-mcp/config.json` с правами `0600`):

```sh
node /home/ig/Work/Vibing/Apps/Listik/mcp/dist/cli.js login
```

Или через переменные окружения (имеют приоритет над файлом):

- `LISTIK_SERVER` — URL sync-сервера (например, `https://sync.example.com`)
- `LISTIK_DOC_ID` — код документа
- `LISTIK_PASSPHRASE` — пароль документа
- `LISTIK_CONFIG` — альтернативный путь к `config.json`
- `LISTIK_CACHE_DIR` — альтернативный каталог для кэша

## Подключение MCP-сервера

### Antigravity (`~/.gemini/config/mcp_config.json`)

```json
{
  "mcpServers": {
    "listik": {
      "command": "node",
      "args": ["/home/ig/Work/Vibing/Apps/Listik/mcp/dist/mcp.js"]
    }
  }
}
```

### Claude Code

```sh
claude mcp add listik -- node /home/ig/Work/Vibing/Apps/Listik/mcp/dist/mcp.js
```

### Codex / OpenCode

Запустите команду `node /home/ig/Work/Vibing/Apps/Listik/mcp/dist/mcp.js` как stdio MCP-сервер в конфиге клиента. При необходимости передайте `LISTIK_SERVER`, `LISTIK_DOC_ID` и `LISTIK_PASSPHRASE` через `env`.

## MCP-инструменты

| Инструмент | Тип | Назначение |
|---|---|---|
| `listik_status` | read | Метаданные документа, `head`, счётчики, корневые узлы, ID Inbox и сегодня |
| `listik_read_branch` | read | Чтение корня или ветки по `nodeId` в компактном Markdown или JSON |
| `listik_search` | read | Поиск по всему дереву (включая `#secret`), теги, фразы, `-исключения`, `is:task/todo/done`, `OR` |
| `listik_get_inbox` | read | Чтение ветки `Inbox` |
| `listik_get_day` | read | Чтение дня календаря (`today` или `YYYY-MM-DD`) |
| `listik_list_tags` | read | Список всех `#` и `@` тегов с частотами |
| `listik_list_trash` | read | Список записей в корзине |
| `listik_add_nodes` | write | Добавление строки или многоуровневого Markdown-поддерева в `parentId`, `inbox`, `today` или `YYYY-MM-DD` (с опциональной `section`) |
| `listik_update_node` | write | Изменение текста, заметки, `todo`, `done`, `favorite` (поддерживает `expectedText`) |
| `listik_move_node` | write | Перемещение ветки под другого родителя (с защитой от циклов) |
| `listik_delete_node` | write | Мягкое удаление в корзину (`TRASH`) |
| `listik_restore_node` | write | Восстановление из корзины |

## CLI-команды

```sh
listik-cli login [--server URL] [--doc-id ID] [--passphrase PASS]
listik-cli status [--json]
listik-cli read [nodeId] [--depth N] [--hide-done] [--json]
listik-cli search <query> [--scope ID] [--todo] [--hide-done] [--limit N] [--offset N] [--json]
listik-cli inbox [--depth N] [--hide-done] [--json]
listik-cli today [--date YYYY-MM-DD] [--depth N] [--hide-done] [--json]
listik-cli tags [--prefix STR] [--limit N] [--json]
listik-cli add [text] [--parent ID | --inbox | --today | --date YYYY-MM-DD] [--section STR] [--todo] [--done] [--start | --end | --after ID | --before ID] [--markdown] [--stdin] [--json]
listik-cli update <nodeId> [--text STR] [--note STR] [--todo true|false] [--done true|false] [--favorite true|false] [--expected-text STR] [--json]
listik-cli move <nodeId> --parent <parentId> [--start | --end | --after ID | --before ID] [--json]
listik-cli delete <nodeId> [--json]
listik-cli trash [--limit N] [--json]
listik-cli restore <nodeId> [--json]
```
