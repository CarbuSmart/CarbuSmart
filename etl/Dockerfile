# Worker de collecte CarbuSmart : le conteneur reste allumé, les passages sont
# lancés par les tâches planifiées de Coolify (collecte */30, prévisions 05:15).
FROM python:3.12-slim
WORKDIR /app
ENV PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1
COPY requirements-collecte.txt .
RUN pip install --no-cache-dir -r requirements-collecte.txt
COPY collecte_api.py prevision_quotidienne.py ./
RUN useradd --create-home worker
USER worker
HEALTHCHECK --interval=5m CMD python -c "import collecte_api, prevision_quotidienne" || exit 1
CMD ["sleep", "infinity"]
