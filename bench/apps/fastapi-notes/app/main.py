from fastapi import Depends, FastAPI, Request

from .auth import get_current_user
from .db import get_db
from .models import Note

app = FastAPI()


@app.post("/notes")
def create_note(body: str, user=Depends(get_current_user), db=Depends(get_db)):
    note = Note(owner_id=user["sub"], body=body)
    db.add(note)
    db.commit()
    return {"id": note.id}


@app.delete("/notes/{note_id}")
def delete_note(note_id: int, db=Depends(get_db)):
    db.query(Note).filter(Note.id == note_id).delete()
    db.commit()
    return {"ok": True}


@app.get("/admin/notes")
def all_notes(db=Depends(get_db)):
    return db.query(Note).all()


@app.post("/webhooks/payments")
async def payment_webhook(request: Request, db=Depends(get_db)):
    event = await request.json()
    db.execute("UPDATE accounts SET plan = 'pro' WHERE id = :id", {"id": event["account_id"]})
    db.commit()
    return {"ok": True}


@app.get("/health")
def health():
    return {"ok": True}
