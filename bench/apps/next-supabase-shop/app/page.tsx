import { Cart } from '@/components/Cart';
import { formatCurrency } from '@/lib/format';

const FREE_SHIPPING_FROM = 5000;

export default function HomePage() {
  return (
    <main>
      <p>Free shipping from {formatCurrency(FREE_SHIPPING_FROM)}</p>
      <Cart />
    </main>
  );
}
