import { useEffect, useState, type FormEvent } from "react";
import { api } from "../lib/api";
import { messageOf, when, withLinks } from "../lib/format";

interface Review {
  reviewId: string;
  displayName: string;
  stars: number;
  reviewText: string;
  createdAt: string;
}

export function ReviewList({ eventId, canWrite }: { eventId: string; canWrite: boolean }) {
  const [reviews, setReviews] = useState<Review[]>([]);
  const [message, setMessage] = useState("");

  useEffect(() => {
    api<{ reviews: Review[] }>(`/events/${eventId}/reviews`)
      .then((data) => setReviews(data.reviews))
      .catch((error) => setMessage(messageOf(error)));
  }, [eventId]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    try {
      await api(`/events/${eventId}/reviews`, {
        method: "POST",
        body: {
          displayName: form.get("displayName"),
          stars: Number(form.get("stars")),
          reviewText: form.get("reviewText"),
        },
      });
      setMessage("Thank you for your review!");
    } catch (error) {
      setMessage(messageOf(error));
    }
  }

  return (
    <section>
      <h2>What guests say</h2>
      {reviews.length === 0 && <p>There are no reviews yet.</p>}
      {reviews.map((review) => (
        <article key={review.reviewId}>
          <h3>
            {review.displayName}, {review.stars} of 5
          </h3>
          <p dangerouslySetInnerHTML={{ __html: withLinks(review.reviewText) }} />
          <small>{when(review.createdAt)}</small>
        </article>
      ))}

      {canWrite && (
        <form onSubmit={submit}>
          <label>
            Your name <input name="displayName" maxLength={40} required />
          </label>
          <label>
            Stars <input name="stars" type="number" min={1} max={5} defaultValue={5} required />
          </label>
          <label>
            Review <textarea name="reviewText" rows={4} maxLength={2000} required />
          </label>
          <button>Send review</button>
        </form>
      )}
      <p role="status">{message}</p>
    </section>
  );
}
