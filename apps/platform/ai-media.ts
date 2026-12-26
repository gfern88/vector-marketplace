export function reviewPhotos(input: unknown): string[] {
  if (input === undefined) return [];
  if (
    !Array.isArray(input) ||
    input.length > 3 ||
    input.some(
      (photo) =>
        typeof photo !== 'string' ||
        photo.length > 85000 ||
        !/^data:image\/jpeg;base64,\/9j\/[a-zA-Z0-9+/]+={0,2}$/.test(photo),
    )
  )
    throw Error('Invalid review photos.');
  return input;
}
export function providerInput(protocol: string, prompt: string, photos: string[]) {
  if (!photos.length) return prompt;
  if (protocol === 'responses')
    return [
      {
        role: 'user',
        content: [
          { type: 'input_text', text: prompt },
          ...photos.map((image_url) => ({ type: 'input_image', image_url, detail: 'low' })),
        ],
      },
    ];
  return [
    { type: 'text', text: prompt },
    ...photos.map((url) =>
      protocol === 'chat'
        ? { type: 'image_url', image_url: { url } }
        : { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: url.split(',')[1] } },
    ),
  ];
}
