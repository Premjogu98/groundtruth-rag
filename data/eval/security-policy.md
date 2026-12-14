# Glimmerfield Labs — Information Security Policy (2026)

This policy sets the minimum security standards for everyone who handles Glimmerfield Labs systems or data.

## Passwords and authentication

Passwords must be at least 14 characters long and must be stored in the company password vault, called "Keystone". Passwords are not rotated on a schedule; they are rotated only when a compromise is suspected.

Access to production systems requires a hardware security key (FIDO2). For all other systems, an authenticator app (TOTP) is accepted as the second factor. SMS codes are not allowed anywhere.

## Incident severity levels

Every security incident is assigned a severity level when it is first triaged.

- SEC-1 (critical): customer data exposed or production fully compromised. The security team must respond within 15 minutes and the incident commander is paged immediately.
- SEC-2 (high): a serious vulnerability being actively exploited, or internal data exposed. The security team must respond within 1 hour.
- SEC-3 (medium): a vulnerability with no known exploitation, or a policy violation without data loss. Response within 1 business day.
- SEC-4 (low): informational findings and minor policy deviations. Response within 5 business days.

## Lost or stolen devices

A lost or stolen device must be reported to the security team within 1 hour of discovery. Once reported, the security team starts a remote wipe, which is completed within 4 hours. The employee must file a police report if the device was stolen outside the home.

## Data retention

Application and access logs are kept for 400 days. Customer sensor data is retained for 7 years, as required by our service contracts. Encrypted backups use AES-256 and are retained for 35 days before being deleted.

## Vulnerability disclosure and bug bounty

External researchers can report vulnerabilities to the security team. Reports are triaged within 3 business days. The bug bounty pays up to $5,000 for critical findings. Researchers must not access customer data and must give us 90 days to fix an issue before disclosing it publicly.

## Third-party software

New third-party libraries must pass a licence and vulnerability check before they are added to a product. Libraries with a known critical vulnerability and no patch available cannot be used.
