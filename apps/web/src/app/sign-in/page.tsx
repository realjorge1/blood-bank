import Link from 'next/link';

// The root layout shows the sign-in prompt until the session is valid.
export default function SignedInPage() {
  return <Link href="/">Continue to Overview</Link>;
}
