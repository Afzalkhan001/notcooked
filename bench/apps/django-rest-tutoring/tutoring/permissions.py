from rest_framework.permissions import SAFE_METHODS, BasePermission

from .models import Profile


class IsTutor(BasePermission):
    message = "This page is for tutors."

    def has_permission(self, request, view):
        return Profile.objects.filter(user_id=request.user.pk, role=Profile.TUTOR).exists()


class IsLessonTutor(BasePermission):
    message = "Only the tutor of this lesson can do that."

    def has_object_permission(self, request, view, lesson):
        return lesson.tutor_id == request.user.pk


class StaffWritesOthersRead(BasePermission):
    def has_permission(self, request, view):
        return request.method in SAFE_METHODS or bool(request.user and request.user.is_staff)
