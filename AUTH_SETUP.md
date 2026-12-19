# Real authentication setup

1. Create a `.env.local` file in the project root and copy `.env.example` into it.
2. Set `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` from Supabase Project Settings > API.
3. In Supabase Authentication > Providers, ensure **Email** is enabled.
   - If you want newly signed-up users to open the dashboard immediately without clicking an email link, disable **Confirm email** under Authentication > Providers > Email.
   - If **Confirm email** is enabled, users must open the confirmation email before signing in with their email and password.
4. In Supabase Authentication > URL Configuration, add the local and deployed app URLs to Redirect URLs:
   - `http://localhost:5173/`
   - your production URL
5. Restart `npm run dev` (or rebuild with `npm run build`) after changing `.env.local`.
