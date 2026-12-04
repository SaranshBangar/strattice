# syntax=docker/dockerfile:1
FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1

WORKDIR /app

# Install bot + worker dependencies (explicitly omits optional torch/chronos-forecasting
# to keep per-user RSS small inside the container memory limit).
COPY requirements.txt ./requirements.txt
COPY strattice/worker/requirements.txt ./strattice/worker/requirements.txt
RUN pip install --upgrade pip \
    && pip install -r requirements.txt -r strattice/worker/requirements.txt

# Copy only runtime code needed by supervisor + bot engine.
COPY config.yaml ./config.yaml
COPY bot ./bot
COPY strattice/worker ./strattice/worker

# Non-root user with writable data directory for per-user ephemeral runtime dirs.
RUN useradd --create-home --shell /usr/sbin/nologin worker \
    && mkdir -p /app/data/users \
    && chown -R worker:worker /app/data

USER worker

# Port 8080 is used ONLY by Vercel Daemon's internal livenessProbe (no inbound traffic).
EXPOSE 8080

CMD ["python", "-u", "strattice/worker/supervisor.py"]
