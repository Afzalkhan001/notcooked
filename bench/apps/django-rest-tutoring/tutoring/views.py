import logging

import requests
from django.conf import settings
from django.core.cache import cache
from django.db import connection
from django.shortcuts import get_object_or_404
from django.utils import timezone
from rest_framework import generics, mixins, status, viewsets
from rest_framework.authtoken.views import ObtainAuthToken
from rest_framework.decorators import action, api_view, permission_classes
from rest_framework.exceptions import ValidationError
from rest_framework.permissions import AllowAny, IsAuthenticated
from rest_framework.response import Response
from rest_framework.views import APIView

from .limits import LoginThrottle, SignupThrottle
from .llm import StudyCoach
from .models import IdentityDocument, Lesson, LessonPackage, Profile
from .permissions import IsLessonTutor, IsTutor, StaffWritesOthersRead
from .serializers import (
    IdentityDocumentSerializer,
    LessonPackageSerializer,
    LessonSerializer,
    NotesSerializer,
    ProfileSerializer,
    PublicTutorSerializer,
    RegisterSerializer,
)
from .storage import recording_link
from .verification import identity_matches

logger = logging.getLogger(__name__)

CALENDAR_KEY = "exam-calendar"
CALENDAR_KEEP_SECONDS = 60 * 60 * 24 * 30


@api_view(["GET"])
@permission_classes([AllowAny])
def health(request):
    connection.ensure_connection()
    return Response({"ok": True})


class RegisterView(generics.CreateAPIView):
    permission_classes = [AllowAny]
    throttle_classes = [SignupThrottle]
    serializer_class = RegisterSerializer


class LoginView(ObtainAuthToken):
    throttle_classes = [LoginThrottle]


class MyProfileView(generics.RetrieveUpdateAPIView):
    serializer_class = ProfileSerializer

    def get_object(self):
        return get_object_or_404(Profile, user=self.request.user)


class TutorListView(generics.ListAPIView):
    permission_classes = [AllowAny]
    serializer_class = PublicTutorSerializer
    queryset = Profile.objects.filter(role=Profile.TUTOR, verified_at__isnull=False).order_by("display_name")


class LessonPackageViewSet(viewsets.ModelViewSet):
    permission_classes = [StaffWritesOthersRead]
    serializer_class = LessonPackageSerializer
    queryset = LessonPackage.objects.all()


class LessonViewSet(
    mixins.CreateModelMixin, mixins.ListModelMixin, mixins.RetrieveModelMixin, viewsets.GenericViewSet
):
    serializer_class = LessonSerializer

    def get_queryset(self):
        user = self.request.user
        return Lesson.objects.filter(student=user) | Lesson.objects.filter(tutor=user)

    def perform_create(self, serializer):
        rate = serializer.validated_data["tutor"].profile.hourly_rate_cents
        minutes = serializer.validated_data.get("minutes", 60)
        serializer.save(student=self.request.user, price_cents=rate * minutes // 60)

    @action(detail=True, methods=["put"], permission_classes=[IsAuthenticated, IsLessonTutor])
    def notes(self, request, pk=None):
        lesson = self.get_object()
        form = NotesSerializer(data=request.data)
        form.is_valid(raise_exception=True)
        lesson.notes = form.validated_data["notes"]
        lesson.save(update_fields=["notes"])
        return Response(self.get_serializer(lesson).data)

    @action(detail=True, methods=["post"])
    def recap(self, request, pk=None):
        lesson = self.get_object()
        if not lesson.notes:
            raise ValidationError("Your tutor has not added notes yet.")
        lesson.recap = StudyCoach().recap(lesson.notes)
        lesson.save(update_fields=["recap"])
        return Response({"recap": lesson.recap})

    @action(detail=True, methods=["get"])
    def recording(self, request, pk=None):
        return Response({"url": recording_link(self.get_object())})

    @action(detail=True, methods=["post"], permission_classes=[IsAuthenticated, IsLessonTutor])
    def recording_upload(self, request, pk=None):
        return Response({"url": recording_link(self.get_object(), method="put_object")})


class IdentityDocumentView(generics.ListCreateAPIView):
    permission_classes = [IsAuthenticated, IsTutor]
    serializer_class = IdentityDocumentSerializer

    def get_queryset(self):
        return IdentityDocument.objects.filter(owner=self.request.user)

    def perform_create(self, serializer):
        serializer.save(owner=self.request.user)


class VerifyTutorView(APIView):
    permission_classes = [IsAuthenticated, IsTutor]

    def post(self, request):
        profile = request.user.profile
        document = request.user.identity_documents.first()
        if document is None:
            raise ValidationError("Upload your ID first.")
        if not identity_matches(document, profile.display_name):
            return Response({"verified": False}, status=status.HTTP_422_UNPROCESSABLE_ENTITY)
        profile.verified_at = timezone.now()
        profile.save(update_fields=["verified_at"])
        return Response({"verified": True})


class ExamCalendarView(APIView):
    """National exam dates, with the last copy we fetched when the source is down."""

    permission_classes = [AllowAny]

    def get(self, request):
        saved = cache.get(CALENDAR_KEY)
        if saved and (timezone.now() - saved["fetched_at"]).total_seconds() < 3600:
            return Response({**saved, "stale": False})
        try:
            reply = requests.get(settings.EXAM_CALENDAR_URL, timeout=5)
            reply.raise_for_status()
            fresh = {"exams": reply.json(), "fetched_at": timezone.now()}
        except (requests.RequestException, ValueError):
            logger.warning("Exam calendar could not be refreshed", exc_info=True)
            if saved:
                return Response({**saved, "stale": True})
            return Response({"detail": "The exam calendar is unavailable."}, status=503)
        cache.set(CALENDAR_KEY, fresh, CALENDAR_KEEP_SECONDS)
        return Response({**fresh, "stale": False})
