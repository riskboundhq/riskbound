// Sending email outside the company.
//
// Tool: send_email
// Params: recipient_domains (list of strings, one per distinct domain),
//         recipient_count (whole number), has_attachment (boolean)
//
//   only internal domains, up to 50 recipients     allow
//   up to 3 recipients, no attachment              allow
//   up to 500 recipients                           ask a human
//   more than 500 recipients                       block
//   any domain on the deny list                    block

@id("email-internal")
permit (principal, action == Action::"act", resource == Tool::"send_email")
when {
  ["example.com"].containsAll(context.recipient_domains) &&
  context.recipient_count <= 50
};

@id("email-external-small")
permit (principal, action == Action::"act", resource == Tool::"send_email")
when { context.recipient_count <= 3 && !context.has_attachment };

@id("email-needs-approval")
permit (principal, action == Action::"act_with_approval", resource == Tool::"send_email")
when { context.recipient_count <= 500 };

@id("email-mass-send")
forbid (principal, action, resource == Tool::"send_email")
when { context.recipient_count > 500 };

@id("email-denied-domains")
forbid (principal, action, resource == Tool::"send_email")
when { context.recipient_domains.containsAny(["competitor.example", "pastebin.example"]) };
