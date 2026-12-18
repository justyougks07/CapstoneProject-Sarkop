"""Bot Telegram khusus owner Sarkop (long polling, tidak butuh URL publik).

    python -m app.telegram_bot

Butuh TELEGRAM_BOT_TOKEN dari @BotFather. Owner mengirim /id ke bot, lalu angkanya diisi ke TELEGRAM_OWNER_CHAT_ID.
Hanya chat itu yang dijawab, karena jawabannya memuat omzet. Isi chat tidak disimpan dan tidak dicatat di log.
"""
from __future__ import annotations

import logging
import os
import time

from dotenv import load_dotenv

from chatbot_ml.config import ML_ROOT, load_config

from .gemini_client import GeminiClient, MessageSettings
from .owner_chat import OwnerChatService, OwnerChatSettings, Previous
from .telegram import TelegramClient, TelegramError

log = logging.getLogger("telegram-bot")
MAX_MESSAGE = 500


class OwnerBot:
    def __init__(self, service: OwnerChatService, client: TelegramClient, owner_chat_id: str):
        self.service, self.client, self.owner = service, client, owner_chat_id
        self.previous: Previous | None = None  # hanya di memori, untuk pertanyaan lanjutan

    def handle(self, update: dict) -> None:
        message = update.get("message") or {}
        chat, text = message.get("chat") or {}, (message.get("text") or "").strip()
        if chat.get("type") != "private":  # hanya chat pribadi, bukan grup
            return
        if text.startswith("/id"):
            reply = f"Chat id: {chat['id']}"
        elif not self.owner or str(chat["id"]) != self.owner:
            reply = "Maaf, bot ini khusus untuk pemilik Sarkop."
        elif not text:
            reply = "Maaf, saya baru bisa membaca pesan teks."
        elif text.startswith("/start"):
            self.previous, reply = None, self.service.replies["sapaan"]
        elif len(text) > MAX_MESSAGE:
            reply = "Maaf, pesannya terlalu panjang. Boleh dipersingkat?"
        else:
            r = self.service.reply(text, self.previous)
            if r.references and r.period:
                self.previous = Previous(r.intent, r.store, r.period.start, r.period.end, r.period.unit)
            elif r.references:
                self.previous = Previous(r.intent, r.store)
            reply = r.reply
        self.client.send(chat["id"], reply)


def poll_once(bot: OwnerBot, offset: int | None, wait: int = 25) -> int | None:
    """Mengambil dan memproses satu kumpulan pesan; mengembalikan offset berikutnya."""
    params = {"timeout": wait, "allowed_updates": ["message"]}
    if offset is not None:
        params["offset"] = offset
    # "timeout" di sini parameter Telegram; timeout HTTP dibuat lebih lama.
    for update in bot.client.call_raw("getUpdates", wait + 10, params):
        offset = update["update_id"] + 1
        try:
            bot.handle(update)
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
        raise SystemExit("TELEGRAM_BOT_TOKEN belum diisi di chatbot-service/.env.")
    cfg = load_config()
    service = OwnerChatService.create(GeminiClient(settings=MessageSettings.from_config(cfg)),
                                      OwnerChatSettings.from_config(cfg))
    if service is None:
        raise SystemExit("Model chatbot belum ada. Jalankan `python -m chatbot_ml.train_text_models` dulu.")
    owner = os.environ.get("TELEGRAM_OWNER_CHAT_ID", "").strip()
    if not owner:
        log.warning("TELEGRAM_OWNER_CHAT_ID kosong: bot hanya menjawab /id.")
    bot, offset = OwnerBot(service, TelegramClient(token), owner), None
    log.info("Bot berjalan. Tekan Ctrl+C untuk berhenti.")
    while True:
        try:
            offset = poll_once(bot, offset)
        except TelegramError as e:
            log.warning("Telegram tidak bisa dihubungi (%s); mencoba lagi dalam 5 detik.", e)
            time.sleep(5)
        except KeyboardInterrupt:
            log.info("Bot berhenti.")
            return


if __name__ == "__main__":
    main()
