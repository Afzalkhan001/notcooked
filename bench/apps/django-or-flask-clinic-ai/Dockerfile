FROM python:3.13-slim

ENV PYTHONUNBUFFERED=1
WORKDIR /srv

COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

COPY clinic ./clinic
COPY docker-entrypoint.sh .
RUN chmod +x docker-entrypoint.sh && useradd --create-home clinic

USER clinic
EXPOSE 8000
ENTRYPOINT ["./docker-entrypoint.sh"]
