import Link from "next/link";

export default function NotFound() {
  return (
    <div className="mx-auto max-w-md space-y-2 py-10 text-center">
      <h1 className="text-xl font-semibold">Not found</h1>
      <p className="text-sm text-fg-2">
        <Link href="/">Back to the tools</Link>
      </p>
    </div>
  );
}
