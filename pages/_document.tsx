import { Html, Head, Main, NextScript } from "next/document";
import { AGE_CONFIRMATION_BOOTSTRAP_SCRIPT } from "@/utils/age-restriction";
import { STORAGE_KEYS } from "@/utils/storage";

export default function Document() {
  return (
    <Html lang="en">
      <Head>
        <script
          data-age-confirmation-key={STORAGE_KEYS.AGE_CONFIRMATION}
          dangerouslySetInnerHTML={{
            __html: AGE_CONFIRMATION_BOOTSTRAP_SCRIPT,
          }}
        />
        <link rel="favicon" href="/shopstr.ico" />
        <link rel="icon" href="/shopstr.ico" />
        <link rel="apple-icon" href="/shopstr.png" />
        <link rel="manifest" href="/manifest.json" />
        <meta name="theme-color" content="#E8E8E8" />
        <link
          rel="preload"
          as="image"
          href="/shopstr-2000x2000.png"
          fetchPriority="high"
        />
      </Head>
      <body>
        <Main />
        <NextScript />
      </body>
    </Html>
  );
}
