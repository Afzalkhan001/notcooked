export async function sendText(phone: string, message: string): Promise<void> {
  // Placeholder until our SMS account is approved: nothing is really sent yet.
  console.log(`Text to number ending in ${phone.slice(-2)}: ${message}`);
}
