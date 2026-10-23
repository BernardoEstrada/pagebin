import { Link } from 'react-router';

export function NotFoundPage() {
  return (
    <div className="flex flex-col items-center gap-3 py-24 text-center">
      <p className="text-6xl font-black opacity-20">404</p>
      <h1 className="text-xl font-semibold">Nothing here</h1>
      <p className="max-w-sm text-sm opacity-70">This page doesn't exist, or you don't have access to it.</p>
      <Link to="/" className="btn btn-primary btn-sm">
        Back to the feed
      </Link>
    </div>
  );
}
