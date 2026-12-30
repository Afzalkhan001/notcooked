from django.contrib.auth import get_user_model
from django.contrib.auth.password_validation import validate_password
from django.db import transaction
from django.utils import timezone
from rest_framework import serializers

from .models import IdentityDocument, Lesson, LessonPackage, Profile

User = get_user_model()

MAX_UPLOAD_BYTES = 5 * 1024 * 1024


def check_upload_size(upload):
    if upload and upload.size > MAX_UPLOAD_BYTES:
        raise serializers.ValidationError("Files can be at most 5 MB.")
    return upload


class RegisterSerializer(serializers.ModelSerializer):
    password = serializers.CharField(write_only=True, validators=[validate_password])
    display_name = serializers.CharField(max_length=80, write_only=True)
    wants_to_tutor = serializers.BooleanField(default=False, write_only=True)

    class Meta:
        model = User
        fields = ["id", "username", "email", "password", "display_name", "wants_to_tutor"]

    @transaction.atomic
    def create(self, data):
        user = User.objects.create_user(data["username"], data.get("email", ""), data["password"])
        role = Profile.TUTOR if data["wants_to_tutor"] else Profile.STUDENT
        Profile.objects.create(user=user, display_name=data["display_name"], role=role)
        return user


class ProfileSerializer(serializers.ModelSerializer):
    class Meta:
        model = Profile
        fields = ["display_name", "bio", "avatar", "hourly_rate_cents", "role", "ai_credits", "verified_at"]
        read_only_fields = ["role", "ai_credits", "verified_at"]

    def validate_avatar(self, upload):
        return check_upload_size(upload)


class PublicTutorSerializer(serializers.ModelSerializer):
    tutor = serializers.IntegerField(source="user_id")

    class Meta:
        model = Profile
        fields = ["tutor", "display_name", "bio", "avatar", "hourly_rate_cents"]


class LessonSerializer(serializers.ModelSerializer):
    tutor = serializers.PrimaryKeyRelatedField(
        queryset=User.objects.filter(profile__role=Profile.TUTOR, profile__verified_at__isnull=False)
    )

    class Meta:
        model = Lesson
        fields = ["id", "student", "tutor", "starts_at", "minutes", "price_cents", "status", "notes", "recap"]
        read_only_fields = ["student", "price_cents", "status", "notes", "recap"]

    def validate_starts_at(self, value):
        if value <= timezone.now():
            raise serializers.ValidationError("Pick a time in the future.")
        return value


class IdentityDocumentSerializer(serializers.ModelSerializer):
    class Meta:
        model = IdentityDocument
        fields = ["id", "file", "created_at"]

    def validate_file(self, upload):
        return check_upload_size(upload)


class LessonPackageSerializer(serializers.ModelSerializer):
    class Meta:
        model = LessonPackage
        fields = ["id", "title", "price_cents", "ai_credits", "active"]


class PackageOrderSerializer(serializers.Serializer):
    package = serializers.PrimaryKeyRelatedField(queryset=LessonPackage.objects.filter(active=True))
    quantity = serializers.IntegerField(min_value=1, max_value=10, default=1)


class IntensiveOrderSerializer(serializers.Serializer):
    weeks = serializers.IntegerField(min_value=1, max_value=8)
    weekly_price_cents = serializers.IntegerField(min_value=100)


class DonationSerializer(serializers.Serializer):
    amount_cents = serializers.IntegerField(min_value=200, max_value=100000)


class QuestionSerializer(serializers.Serializer):
    question = serializers.CharField(max_length=500)


class EssaySerializer(serializers.Serializer):
    essay = serializers.CharField(max_length=8000)


class TopicSerializer(serializers.Serializer):
    topic = serializers.CharField(max_length=120)


class NotesSerializer(serializers.Serializer):
    notes = serializers.CharField(max_length=6000)
