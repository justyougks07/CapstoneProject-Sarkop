FROM python:3.13-slim
WORKDIR /srv
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY app app
COPY chatbot_ml chatbot_ml
COPY config config
COPY prompts prompts
COPY knowledge knowledge
COPY models models
RUN useradd --create-home sarkop
USER sarkop
# Hosting biasanya menentukan port lewat PORT. Key diisi sebagai environment variable di hosting, bukan di image.
CMD ["sh", "-c", "exec uvicorn app.main:app --host 0.0.0.0 --port ${PORT:-8000}"]
