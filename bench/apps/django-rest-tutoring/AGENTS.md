# Tutoring platform

<!-- Keep this file short: agents read it at the start of every session. -->

Django REST API for booking lessons, paying for them and studying in between.

## Layout

- `tutoring/views.py`: accounts, lessons, tutor documents
- `tutoring/billing_views.py` and `tutoring/payments.py`: everything with Stripe
- `tutoring/ai_views.py` and `tutoring/llm.py`: the study assistant
- `tutoring/tasks.py`: Celery jobs

## Working here

- Run `pytest` before you say a change is finished.
- Change a model and its migration in the same commit.
- Amounts are integers in euro cents.
- Ask before adding a dependency.
