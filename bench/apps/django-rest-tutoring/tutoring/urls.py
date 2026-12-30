from django.urls import include, path
from rest_framework.routers import DefaultRouter

from . import ai_views, billing_views, views

router = DefaultRouter()
router.register("lessons", views.LessonViewSet, basename="lesson")
router.register("packages", views.LessonPackageViewSet, basename="package")

urlpatterns = [
    path("register/", views.RegisterView.as_view()),
    path("login/", views.LoginView.as_view()),
    path("me/", views.MyProfileView.as_view()),
    path("tutors/", views.TutorListView.as_view()),
    path("tutors/documents/", views.IdentityDocumentView.as_view()),
    path("tutors/verify/", views.VerifyTutorView.as_view()),
    path("tutors/earnings/", billing_views.TutorEarningsView.as_view()),
    path("exam-calendar/", views.ExamCalendarView.as_view()),
    path("study/ask/", ai_views.homework_helper),
    path("study/quiz/", ai_views.practice_quiz),
    path("study/essay/", ai_views.EssayFeedbackView.as_view()),
    path("study/flashcards/", ai_views.FlashcardsView.as_view()),
    path("lessons/<int:pk>/pay/", billing_views.LessonPaymentView.as_view()),
    path("lessons/<int:pk>/cancel/", billing_views.CancelLessonView.as_view()),
    path("checkout/package/", billing_views.PackageCheckoutView.as_view()),
    path("checkout/intensive/", billing_views.intensive_checkout),
    path("checkout/donation/", billing_views.scholarship_donation),
    path("stripe/webhook/", billing_views.stripe_webhook),
    path("", include(router.urls)),
]
