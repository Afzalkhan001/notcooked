from rest_framework.decorators import api_view, permission_classes
from rest_framework.permissions import AllowAny, IsAuthenticated
from rest_framework.response import Response
from rest_framework.views import APIView

from .limits import EssayThrottle, daily_allowance, spend_ai_credit
from .llm import StudyCoach, build_quiz, explain, review_essay
from .serializers import EssaySerializer, NotesSerializer, QuestionSerializer, TopicSerializer


def read_field(form_class, request, name):
    form = form_class(data=request.data)
    form.is_valid(raise_exception=True)
    return form.validated_data[name]


@api_view(["POST"])
@permission_classes([AllowAny])
def homework_helper(request):
    """Question box on the home page."""
    question = read_field(QuestionSerializer, request, "question")
    return Response({"answer": explain(question)})


@api_view(["POST"])
@permission_classes([IsAuthenticated])
@daily_allowance("quiz", times=10)
def practice_quiz(request):
    topic = read_field(TopicSerializer, request, "topic")
    return Response({"quiz": build_quiz(topic)})


class EssayFeedbackView(APIView):
    throttle_classes = [EssayThrottle]

    def post(self, request):
        essay = read_field(EssaySerializer, request, "essay")
        return Response({"feedback": review_essay(essay)})


class FlashcardsView(APIView):
    def post(self, request):
        notes = read_field(NotesSerializer, request, "notes")
        spend_ai_credit(request.user)
        return Response({"flashcards": StudyCoach().flashcards(notes)})
