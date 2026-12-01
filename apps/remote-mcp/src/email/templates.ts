export function magicLinkEmail(input: { link: string; expiresMinutes: number }): {
  subject: string;
  text: string;
  html: string;
} {
  const subject = "Sign in to Aroko";
  const text = [
    "Sign in to Aroko",
    "",
    `Open this link to continue (expires in ${input.expiresMinutes} minutes):`,
    input.link,
    "",
    "If you did not request this, you can ignore this email.",
    "Aroko never asks for your password — this product is passwordless."
  ].join("\n");
  const html = `<!doctype html>
<html><body style="margin:0;background:#eef1f4;font-family:'IBM Plex Sans',Segoe UI,sans-serif;color:#101820;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="padding:32px 16px;">
    <tr><td align="center">
      <table role="presentation" width="480" cellspacing="0" cellpadding="0" style="background:#fbfcfd;border:1px solid #c5ced8;padding:28px;">
        <tr><td style="font-family:Georgia,serif;font-size:28px;letter-spacing:-0.03em;">Aroko</td></tr>
        <tr><td style="padding-top:18px;font-size:18px;">Sign in to continue</td></tr>
        <tr><td style="padding-top:10px;color:#5a6573;line-height:1.45;">
          This link expires in ${input.expiresMinutes} minutes and can be used once.
        </td></tr>
        <tr><td style="padding-top:22px;">
          <a href="${escapeAttr(input.link)}" style="display:inline-block;background:#1f4b7a;color:#f7fafc;text-decoration:none;padding:12px 16px;">
            Continue to Aroko
          </a>
        </td></tr>
        <tr><td style="padding-top:22px;color:#5a6573;font-size:13px;line-height:1.45;">
          If the button does not work, paste this URL into your browser:<br/>
          <span style="word-break:break-all;">${escapeHtml(input.link)}</span>
        </td></tr>
      </table>
    </td></tr>
  </table>
</body></html>`;
  return { subject, text, html };
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function escapeAttr(value: string): string {
  return escapeHtml(value).replaceAll("'", "&#39;");
}
