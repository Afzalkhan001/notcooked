import { useState } from "react";
import { addDoc, collection, serverTimestamp } from "firebase/firestore";
import { getDownloadURL, ref, uploadBytes } from "firebase/storage";
import { db, storage } from "../firebase";
import { api } from "../api";

export default function Sell({ user }) {
  const [title, setTitle] = useState("");
  const [price, setPrice] = useState("");
  const [description, setDescription] = useState("");
  const [files, setFiles] = useState([]);

  async function suggest() {
    const { description: text } = await api("/ai/describe", { title });
    setDescription(text);
  }

  async function publish(event) {
    event.preventDefault();
    const urls = [];
    for (const file of files) {
      const target = ref(storage, `listing-images/${user.uid}/${Date.now()}-${file.name}`);
      await uploadBytes(target, file);
      urls.push(await getDownloadURL(target));
    }
    await addDoc(collection(db, "listings"), {
      title,
      price: Number(price),
      description,
      imageUrl: urls[0] ?? null,
      sellerId: user.uid,
      createdAt: serverTimestamp(),
    });
  }

  return (
    <form onSubmit={publish}>
      <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Title" required />
      <input value={price} onChange={(e) => setPrice(e.target.value)} type="number" min="1" required />
      <textarea value={description} onChange={(e) => setDescription(e.target.value)} />
      <button type="button" onClick={suggest}>Write it for me</button>
      <input type="file" multiple accept="image/*" onChange={(e) => setFiles([...e.target.files])} />
      <button type="submit">List item</button>
    </form>
  );
}
