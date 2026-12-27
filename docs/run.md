# Развёртывание

Для запуска на Linux нужны Git, Docker и Docker Compose. Данные хранятся в SQLite в томе `store`.

## Подготовка

```sh
git clone https://github.com/junkq/dipsync.git
cd dipsync
cp -n .env.example .env
```

Заполните `.env` на сервере.

| Переменная | Значение |
| --- | --- |
| `TELEGRAM_BOT_TOKEN` | Токен бота из [BotFather](https://t.me/BotFather) |
| `OPENAI_API_KEY` | Ключ OpenAI для модели `gpt-6-luna` |

Процесс в контейнере работает с UID и GID 1000. Если файл принадлежит пользователю с UID 1000, выполните `chmod 600 .env`. Если работаете от root на отдельном VPS, выполните `chown root:1000 .env` и `chmod 640 .env`.

Бот получает сообщения через long polling. Для одного токена запускайте один экземпляр. Если ранее использовали webhook, отключите его. Публиковать порты контейнера не требуется. Нужны исходящие HTTPS-запросы к Telegram и OpenAI.

## Первый запуск

```sh
docker compose up -d --build --wait
docker compose ps
docker compose exec bot node src/cli.mjs invite 1 5
```

В выводе `docker compose ps` у сервиса `bot` должен появиться статус `healthy`. При ошибке проверьте права на `.env` и журнал `docker compose logs --tail=30 bot`.

## Обновление

После изменения кода или ключей выполните `docker compose up -d --build --force-recreate --wait`. При перезапуске очищаются незавершённые проверки файлов и текущий диалог. Каталог и история продаж остаются в томе `store`. Последний отчёт доступен по команде `/summary`.
