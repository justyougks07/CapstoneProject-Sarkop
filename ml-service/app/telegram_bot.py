"""Bot Telegram Sarkop (long polling, tidak butuh URL publik).

    python -m app.telegram_bot

Butuh TELEGRAM_BOT_TOKEN dari @BotFather di ml-service/.env. Perintah /id menampilkan chat id, yang diisikan
pemilik ke TELEGRAM_OWNER_CHAT_ID supaya menerima keluhan. Isi chat tidak disimpan dan tidak dicatat di log.
"""
from __future__ import annotations

import logging
import os
import time

from dotenv import load_dotenv

from estimator.config import ML_ROOT, load_config

from .chatbot import ChatService, ChatSettings
from .gemini_client import GeminiClient, MessageSettings
from .telegram import TelegramClient, TelegramError

log = logging.getLogger("telegram-bot")
MAX_MESSAGE = 500


def handle_update(update: dict, service: ChatService, client: TelegramClient) -> None:
    message = update.get("message") or {}
    chat, text = message.get("chat") or {}, (message.get("text") or "").strip()
    if chat.get("type") != "private":  # hanya chat pribadi, bukan grup
        return
    if not text:
        reply = "Maaf, Kak, saya baru bisa membaca pesan teks."
    elif text.startswith("/start"):
        reply = service.replies["sapaan"]
    elif text.startswith("/id"):
        reply = f"Chat id: {chat['id']}"
    elif len(text) > MAX_MESSAGE:
        reply = "Maaf, Kak, pesannya terlalu panjang. Boleh dipersingkat?"
    else:
        reply = service.reply(text).reply
    client.send(chat["id"], reply)


def poll_once(service: ChatService, client: TelegramClient, offset: int | None, wait: int = 25) -> int | None:
    """Mengambil dan memproses satu kumpulan pesan; mengembalikan offset berikutnya."""
    params = {"timeout": wait, "allowed_updates": ["message"]}
    if offset is not None:
        params["offset"] = offset
    # "timeout" di sini parameter Telegram; timeout HTTP dibuat lebih lama.
    for update in client.call_raw("getUpdates", wait + 10, params):
        offset = update["update_id"] + 1
        try:
            handle_update(update, service, client)
        except TelegramError as e:
            log.warning("Balasan gagal dikirim: %s", e)
        except Exception as e:  # noqa: BLE001 - satu pesan bermasalah tidak boleh mematikan bot
            log.error("Pesan gagal diproses: %s", type(e).__name__)
    return offset


def main() -> None:
    load_dotenv(ML_ROOT / ".env")
    logging.basicConfig(level=os.environ.get("LOG_LEVEL", "INFO"))
    logging.getLogger("httpx").setLevel(logging.WARNING)
    token = os.environ.get("TELEGRAM_BOT_TOKEN", "").strip()
    if not token:
        raise SystemExit("TELEGRAM_BOT_TOKEN belum diisi di ml-service/.env.")
    cfg = load_config()
    service = ChatService.create(GeminiClient(settings=MessageSettings.from_config(cfg)), ChatSettings.from_config(cfg))
    if service is None:
        raise SystemExit("Model chatbot belum ada. Jalankan `python -m estimator.train_text_models` dulu.")
    client, offset = TelegramClient(token), None
    log.info("Bot berjalan. Tekan Ctrl+C untuk berhenti.")
    while True:
        try:
            offset = poll_once(service, client, offset)
        except TelegramError as e:
            log.warning("Telegram tidak bisa dihubungi (%s); mencoba lagi dalam 5 detik.", e)
            time.sleep(5)
        except KeyboardInterrupt:
            log.info("Bot berhenti.")
            return


if __name__ == "__main__":
    main()
