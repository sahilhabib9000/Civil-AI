import fs from "node:fs";

const file = "src/components/ContactFooter.tsx";
let source = fs.readFileSync(file, "utf8");

function replaceOnce(before, after, label) {
  if (!source.includes(before)) throw new Error(`Contact form patch could not find ${label}`);
  source = source.replace(before, after);
}

replaceOnce(
  "  const [submitted, setSubmitted] = useState(false);",
  "  const [submitted, setSubmitted] = useState(false);\n  const [isSubmitting, setIsSubmitting] = useState(false);",
  "submitted state"
);

replaceOnce(
  "  const handleSubmit = (e: FormEvent) => {",
  "  const handleSubmit = async (e: FormEvent) => {",
  "submit handler"
);

replaceOnce(
  "    setError('');\n    setSubmitted(true);",
  `    setError('');
    setIsSubmitting(true);
    try {
      const response = await fetch('https://civil-ai-backend.sahilhabib9000.workers.dev/api/contact', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: trimmedName,
          email: trimmedEmail,
          projectType: projectType.trim(),
          message: trimmedMessage,
        }),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(typeof result.error === 'string' ? result.error : 'Could not send your enquiry. Please try again.');
      }
      setSubmitted(true);
    } catch (submitError) {
      setError(submitError instanceof Error ? submitError.message : 'Could not send your enquiry. Please try again.');
    } finally {
      setIsSubmitting(false);
    }`,
  "email submission handler"
);

source = source.replaceAll("hello@civil-ai.pages.dev", "sahilhabib9000@gmail.com");
source = source.replace(
  "has been\n                    prepared. You can also send a direct note to{' '}",
  "has been sent to the CIVIL AI team. We will reply to your email address. You can also contact us at{' '}"
);
replaceOnce(
  "                      type=\"submit\"\n                      className=",
  "                      type=\"submit\"\n                      disabled={isSubmitting}\n                      className=",
  "submit button state"
);
replaceOnce(
  "      </footer>",
  `      <nav aria-label="Legal information" className="mt-5 flex flex-wrap gap-x-5 gap-y-2 text-xs text-[#8E9BA3]">
        <a href="/privacy-policy.html" className="transition-colors hover:text-[#F4F1EA]">Privacy Policy</a>
        <a href="/terms-of-service.html" className="transition-colors hover:text-[#F4F1EA]">Terms of Service</a>
      </nav>
      </footer>`,
  "legal footer links"
);

replaceOnce(
  "                      Send Project Enquiry",
  "                      {isSubmitting ? 'Sending...' : 'Send Project Enquiry'}",
  "submit button label"
);

fs.writeFileSync(file, source);
console.log("Contact form now submits to the CIVIL AI enquiry API.");
