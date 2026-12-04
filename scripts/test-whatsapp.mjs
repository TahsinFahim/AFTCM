const version = process.env.WA_GRAPH_VERSION?.trim();
const phoneId = process.env.WA_PHONE_NUMBER_ID?.trim();
const token = process.env.WA_ACCESS_TOKEN?.trim();
const recipient = process.env.WA_TEST_RECIPIENT?.trim();

if (!/^v\d+\.\d+$/.test(version ?? '') || !/^\d+$/.test(phoneId ?? '') ||
    !token || !/^[1-9]\d{6,14}$/.test(recipient ?? '')) {
  console.error('Fill WA_GRAPH_VERSION, WA_PHONE_NUMBER_ID, WA_ACCESS_TOKEN and WA_TEST_RECIPIENT in .env. Use digits with country code for the recipient.');
  process.exit(1);
}

if (!process.argv.includes('--send')) {
  console.log('Test configuration is present. Add --send to send the hello_world template to the configured test recipient.');
  process.exit(0);
}

try {
  const response = await fetch(`https://graph.facebook.com/${version}/${phoneId}/messages`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      messaging_product: 'whatsapp',
      to: recipient,
      type: 'template',
      template: { name: 'hello_world', language: { code: 'en_US' } }
    }),
    signal: AbortSignal.timeout(15000)
  });
  const result = await response.json();
  if (!response.ok || !result.messages?.[0]?.id) {
    console.error('Meta did not confirm acceptance.', {
      status: response.status,
      code: result.error?.code,
      subcode: result.error?.error_subcode
    });
    process.exitCode = 1;
  } else {
    console.log('Meta accepted the test message. Check the recipient’s WhatsApp for delivery.');
  }
} catch {
  console.error('Could not confirm delivery request. Check connectivity and the recipient’s WhatsApp before retrying.');
  process.exitCode = 1;
}
