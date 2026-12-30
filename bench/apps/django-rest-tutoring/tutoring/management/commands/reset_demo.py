from django.conf import settings
from django.core.management.base import BaseCommand, CommandError

from tutoring.models import Lesson, Purchase


class Command(BaseCommand):
    help = "Empty the lessons and purchases on a developer laptop. Run by hand only."

    def handle(self, *args, **options):
        if not settings.DEBUG:
            raise CommandError("This command only works with DEBUG=1.")
        name = settings.DATABASES["default"]["NAME"]
        typed = input(f"Type the database name ({name}) to remove all lessons and purchases: ")
        if typed != name:
            raise CommandError("Nothing was removed.")
        Purchase.objects.all().delete()
        Lesson.objects.all().delete()
        self.stdout.write(self.style.SUCCESS("The demo data is gone."))
