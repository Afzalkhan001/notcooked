from django.urls import include, path

from tutoring.views import health

urlpatterns = [
    path("health/", health),
    path("api/", include("tutoring.urls")),
]
