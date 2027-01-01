CREATE INDEX sales_receipt_no ON sales (receipt_no);
CREATE INDEX sales_guest_name ON sales (lower(guest_name));
