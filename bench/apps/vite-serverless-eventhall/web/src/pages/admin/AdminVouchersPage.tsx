import { useEffect, useState } from "react";
import { api } from "../../lib/api";
import { euros, messageOf } from "../../lib/format";

interface Voucher {
  voucherCode: string;
  recipientName: string;
  recipientEmail: string;
  amountCents: number;
  balanceCents: number;
  status: "unpaid" | "active" | "blocked";
}

export function AdminVouchersPage() {
  const [vouchers, setVouchers] = useState<Voucher[]>([]);
  const [filter, setFilter] = useState("");
  const [message, setMessage] = useState("");

  useEffect(() => {
    api<{ vouchers: Voucher[] }>("/admin/vouchers")
      .then((data) => setVouchers(data.vouchers))
      .catch((error) => setMessage(messageOf(error)));
  }, []);

  async function adjust(voucher: Voucher) {
    const euro = Number(window.prompt("Add or take off how many euros? For example 10 or -10"));
    if (!euro) return;
    const reason = window.prompt("Why?");
    if (!reason) return;
    try {
      const data = await api<{ voucher: Voucher }>(`/admin/vouchers/${voucher.voucherCode}/adjust`, {
        method: "POST",
        body: { deltaCents: Math.round(euro * 100), reason },
      });
      setVouchers((current) =>
        current.map((item) => (item.voucherCode === voucher.voucherCode ? data.voucher : item)),
      );
      setMessage("The voucher is changed");
    } catch (error) {
      setMessage(messageOf(error));
    }
  }

  const words = filter.trim().toLowerCase();
  const shown = vouchers.filter((voucher) =>
    `${voucher.voucherCode} ${voucher.recipientName} ${voucher.recipientEmail}`.toLowerCase().includes(words),
  );

  return (
    <>
      <h1>Vouchers</h1>
      <input
        type="search"
        placeholder="Code, name or e-mail"
        value={filter}
        onChange={(event) => setFilter(event.target.value)}
      />
      <p role="status">{message}</p>
      <table>
        <thead>
          <tr>
            <th>Code</th>
            <th>For</th>
            <th>Bought for</th>
            <th>Left</th>
            <th>Status</th>
            <th></th>
          </tr>
        </thead>
        <tbody>
          {shown.map((voucher) => (
            <tr key={voucher.voucherCode}>
              <td>{voucher.voucherCode}</td>
              <td>
                {voucher.recipientName}, {voucher.recipientEmail}
              </td>
              <td>{euros(voucher.amountCents)}</td>
              <td>{euros(voucher.balanceCents)}</td>
              <td>{voucher.status}</td>
              <td>
                <button type="button" className="plain" onClick={() => adjust(voucher)}>
                  Change
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
}
