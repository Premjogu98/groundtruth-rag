FROM python:3.12-slim

ENV PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    PIP_NO_CACHE_DIR=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1

WORKDIR /app

# Install deps first so this layer is cached until requirements.txt changes.
COPY requirements.txt .
RUN pip install -r requirements.txt

# Code is also bind-mounted by docker-compose, so edits on the host are live.
COPY . .

EXPOSE 8000
# The API server. docker-compose overrides this with --reload for development.
# The CLI still works alongside it: docker compose exec backend python cli.py ...
CMD ["uvicorn", "server:app", "--host", "0.0.0.0", "--port", "8000"]
