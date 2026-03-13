import { PrismaClient } from "@prisma/client";
import { hashPassword } from "./auth";
import { buildPlaceholderImage, slugify } from "./helpers";

const prisma = new PrismaClient();

type CategorySeed = {
  slug: string;
  name: string;
  description: string;
  sortOrder: number;
};

type ProductSeed = {
  slug: string;
  name: string;
  categorySlug: string;
  description: string;
  priceVnd: number;
  compareAtVnd?: number;
  featured?: boolean;
  sku: string;
  size: string;
  color: string;
  stockQty: number;
};

type LookbookSeed = {
  slug: string;
  title: string;
  description: string;
  coverSeed: string;
  productSlugs: string[];
};

const categorySeeds: CategorySeed[] = [
  {
    slug: "women",
    name: "Women",
    description: "Modern silhouettes with premium drape and refined structure.",
    sortOrder: 0,
  },
  {
    slug: "men",
    name: "Men",
    description: "Contemporary tailoring and elevated daily essentials.",
    sortOrder: 1,
  },
  {
    slug: "outerwear",
    name: "Outerwear",
    description: "Layering pieces from weather-ready coats to statement jackets.",
    sortOrder: 2,
  },
  {
    slug: "knitwear",
    name: "Knitwear",
    description: "Soft textures, sharp fits, and seasonless knit staples.",
    sortOrder: 3,
  },
  {
    slug: "denim",
    name: "Denim",
    description: "Structured jeans and utility denim for effortless styling.",
    sortOrder: 4,
  },
  {
    slug: "accessories",
    name: "Accessories",
    description: "Bags, belts, jewelry, and accents to finish every look.",
    sortOrder: 5,
  },
  {
    slug: "footwear",
    name: "Footwear",
    description: "Polished boots and clean sneakers built for all-day wear.",
    sortOrder: 6,
  },
];

const productSeeds: ProductSeed[] = [
  {
    slug: "satin-column-dress",
    name: "Satin Column Dress",
    categorySlug: "women",
    description: "Bias-cut satin dress with elegant drape and clean neckline.",
    priceVnd: 2590000,
    compareAtVnd: 3190000,
    featured: true,
    sku: "WDRS-SATN-01",
    size: "M",
    color: "Champagne",
    stockQty: 34,
  },
  {
    slug: "sculpted-wrap-blazer",
    name: "Sculpted Wrap Blazer",
    categorySlug: "women",
    description: "Structured wrap blazer with soft shoulder shaping and cinched waist.",
    priceVnd: 2390000,
    compareAtVnd: 2890000,
    featured: true,
    sku: "WBLZ-SCLP-01",
    size: "M",
    color: "Ivory",
    stockQty: 42,
  },
  {
    slug: "pleated-midi-skirt",
    name: "Pleated Midi Skirt",
    categorySlug: "women",
    description: "Fluid pleated skirt with subtle sheen and graceful movement.",
    priceVnd: 1490000,
    compareAtVnd: 1890000,
    sku: "WSKT-PLTD-01",
    size: "M",
    color: "Mocha",
    stockQty: 56,
  },
  {
    slug: "silk-cami-top",
    name: "Silk Cami Top",
    categorySlug: "women",
    description: "Silk cami with adjustable straps and flattering V-neck line.",
    priceVnd: 990000,
    compareAtVnd: 1290000,
    sku: "WTOP-SILK-01",
    size: "S",
    color: "Pearl",
    stockQty: 64,
  },
  {
    slug: "tailored-wide-leg-trousers",
    name: "Tailored Wide-Leg Trousers",
    categorySlug: "women",
    description: "High-rise trousers with elongated wide-leg silhouette.",
    priceVnd: 1690000,
    compareAtVnd: 2090000,
    featured: true,
    sku: "WTRS-WIDE-01",
    size: "M",
    color: "Black",
    stockQty: 51,
  },
  {
    slug: "relaxed-wool-overshirt",
    name: "Relaxed Wool Overshirt",
    categorySlug: "men",
    description: "Soft wool blend overshirt for polished transitional layering.",
    priceVnd: 1690000,
    compareAtVnd: 2190000,
    featured: true,
    sku: "MSHR-WOOL-01",
    size: "L",
    color: "Charcoal",
    stockQty: 48,
  },
  {
    slug: "sharp-lapel-suit-jacket",
    name: "Sharp Lapel Suit Jacket",
    categorySlug: "men",
    description: "Single-breasted suit jacket with crisp lapel and clean fit.",
    priceVnd: 2990000,
    compareAtVnd: 3590000,
    featured: true,
    sku: "MJKT-SUIT-01",
    size: "L",
    color: "Midnight",
    stockQty: 28,
  },
  {
    slug: "tapered-technical-pants",
    name: "Tapered Technical Pants",
    categorySlug: "men",
    description: "Technical stretch pants with tailored taper and utility comfort.",
    priceVnd: 1490000,
    compareAtVnd: 1890000,
    sku: "MPNT-TECH-01",
    size: "L",
    color: "Graphite",
    stockQty: 67,
  },
  {
    slug: "knit-polo-luxe",
    name: "Knit Polo Luxe",
    categorySlug: "men",
    description: "Fine knit polo with understated texture and modern fit.",
    priceVnd: 1190000,
    compareAtVnd: 1590000,
    sku: "MTOP-POLO-01",
    size: "M",
    color: "Navy",
    stockQty: 73,
  },
  {
    slug: "cotton-oxford-shirt",
    name: "Cotton Oxford Shirt",
    categorySlug: "men",
    description: "Premium oxford shirt with versatile tailoring and soft hand feel.",
    priceVnd: 1090000,
    compareAtVnd: 1390000,
    sku: "MSHR-OXFD-01",
    size: "L",
    color: "White",
    stockQty: 82,
  },
  {
    slug: "linen-relaxed-shirt",
    name: "Linen Relaxed Shirt",
    categorySlug: "men",
    description: "Breathable linen shirt with resort-inspired relaxed cut.",
    priceVnd: 1290000,
    compareAtVnd: 1690000,
    sku: "MSHR-LINN-01",
    size: "L",
    color: "Sand",
    stockQty: 59,
  },
  {
    slug: "trench-coat-stone",
    name: "Trench Coat Stone",
    categorySlug: "outerwear",
    description: "Classic trench in water-resistant twill with modern proportions.",
    priceVnd: 3290000,
    compareAtVnd: 3990000,
    featured: true,
    sku: "OWTR-TREN-01",
    size: "M",
    color: "Stone",
    stockQty: 26,
  },
  {
    slug: "cropped-leather-jacket",
    name: "Cropped Leather Jacket",
    categorySlug: "outerwear",
    description: "Boxy cropped jacket crafted in supple vegan leather.",
    priceVnd: 2790000,
    compareAtVnd: 3390000,
    featured: true,
    sku: "OWJK-LETH-01",
    size: "M",
    color: "Jet Black",
    stockQty: 32,
  },
  {
    slug: "puffer-vest-midnight",
    name: "Puffer Vest Midnight",
    categorySlug: "outerwear",
    description: "Lightweight insulated vest with clean matte finish.",
    priceVnd: 1790000,
    compareAtVnd: 2290000,
    sku: "OWVT-PUFF-01",
    size: "L",
    color: "Midnight",
    stockQty: 45,
  },
  {
    slug: "wool-long-coat",
    name: "Wool Long Coat",
    categorySlug: "outerwear",
    description: "Full-length wool coat with relaxed shoulder and elevated drape.",
    priceVnd: 3590000,
    compareAtVnd: 4290000,
    sku: "OWCT-WOOL-01",
    size: "L",
    color: "Espresso",
    stockQty: 21,
  },
  {
    slug: "merino-ribbed-turtleneck",
    name: "Merino Ribbed Turtleneck",
    categorySlug: "knitwear",
    description: "Soft merino turtleneck with close fit and rib texture.",
    priceVnd: 1390000,
    compareAtVnd: 1790000,
    sku: "KNIT-MRNO-01",
    size: "M",
    color: "Charcoal",
    stockQty: 63,
  },
  {
    slug: "chunky-cable-cardigan",
    name: "Chunky Cable Cardigan",
    categorySlug: "knitwear",
    description: "Oversized cable-knit cardigan with rich texture and warmth.",
    priceVnd: 1590000,
    compareAtVnd: 1990000,
    sku: "KNIT-CABL-01",
    size: "M",
    color: "Oatmeal",
    stockQty: 44,
  },
  {
    slug: "cashmere-crewneck",
    name: "Cashmere Crewneck",
    categorySlug: "knitwear",
    description: "Lightweight cashmere crewneck for effortless luxe layering.",
    priceVnd: 1890000,
    compareAtVnd: 2390000,
    featured: true,
    sku: "KNIT-CSHM-01",
    size: "L",
    color: "Camel",
    stockQty: 38,
  },
  {
    slug: "high-rise-straight-jean",
    name: "High-Rise Straight Jean",
    categorySlug: "denim",
    description: "Vintage-inspired high-rise straight denim with clean wash.",
    priceVnd: 1290000,
    compareAtVnd: 1690000,
    sku: "DNM-HRST-01",
    size: "28",
    color: "Indigo",
    stockQty: 77,
  },
  {
    slug: "washed-black-slim-jean",
    name: "Washed Black Slim Jean",
    categorySlug: "denim",
    description: "Slim-fit jean in washed black denim with subtle stretch.",
    priceVnd: 1190000,
    compareAtVnd: 1490000,
    sku: "DNM-BKSL-01",
    size: "31",
    color: "Washed Black",
    stockQty: 85,
  },
  {
    slug: "denim-utility-jacket",
    name: "Denim Utility Jacket",
    categorySlug: "denim",
    description: "Boxy denim jacket with utility pockets and reinforced seams.",
    priceVnd: 1690000,
    compareAtVnd: 2190000,
    sku: "DNM-UTJK-01",
    size: "L",
    color: "Blue Gray",
    stockQty: 52,
  },
  {
    slug: "mini-crossbody-bag",
    name: "Mini Crossbody Bag",
    categorySlug: "accessories",
    description: "Compact crossbody bag with magnetic flap and adjustable strap.",
    priceVnd: 990000,
    compareAtVnd: 1290000,
    featured: true,
    sku: "ACC-BAGM-01",
    size: "One Size",
    color: "Toffee",
    stockQty: 66,
  },
  {
    slug: "sculptural-hoop-earrings",
    name: "Sculptural Hoop Earrings",
    categorySlug: "accessories",
    description: "Lightweight statement hoops with brushed gold finish.",
    priceVnd: 590000,
    compareAtVnd: 790000,
    sku: "ACC-HOOP-01",
    size: "One Size",
    color: "Gold",
    stockQty: 91,
  },
  {
    slug: "leather-belt-signature",
    name: "Leather Belt Signature",
    categorySlug: "accessories",
    description: "Premium leather belt with minimalist brushed buckle.",
    priceVnd: 690000,
    compareAtVnd: 890000,
    sku: "ACC-BELT-01",
    size: "One Size",
    color: "Black",
    stockQty: 97,
  },
  {
    slug: "silk-square-scarf",
    name: "Silk Square Scarf",
    categorySlug: "accessories",
    description: "Printed silk scarf for neck, hair, or bag styling accents.",
    priceVnd: 790000,
    compareAtVnd: 990000,
    sku: "ACC-SCRF-01",
    size: "One Size",
    color: "Terracotta",
    stockQty: 84,
  },
  {
    slug: "leather-ankle-boots",
    name: "Leather Ankle Boots",
    categorySlug: "footwear",
    description: "Streamlined ankle boots with block heel and side zip closure.",
    priceVnd: 2190000,
    compareAtVnd: 2690000,
    featured: true,
    sku: "SHOE-ANKL-01",
    size: "39",
    color: "Black",
    stockQty: 41,
  },
  {
    slug: "minimal-white-sneakers",
    name: "Minimal White Sneakers",
    categorySlug: "footwear",
    description: "Clean leather sneakers with lightweight sole and tonal details.",
    priceVnd: 1590000,
    compareAtVnd: 1990000,
    sku: "SHOE-SNEK-01",
    size: "42",
    color: "White",
    stockQty: 72,
  },
];

const lookbookSeeds: LookbookSeed[] = [
  {
    slug: "city-tailoring",
    title: "City Tailoring",
    description: "Sharp layers for weekday movement and polished transitions.",
    coverSeed: "city tailoring modern fashion",
    productSlugs: [
      "sculpted-wrap-blazer",
      "tailored-wide-leg-trousers",
      "sharp-lapel-suit-jacket",
      "cotton-oxford-shirt",
      "leather-belt-signature",
    ],
  },
  {
    slug: "monochrome-weekend",
    title: "Monochrome Weekend",
    description: "Off-duty black and neutrals with clean sporty accents.",
    coverSeed: "monochrome weekend fashion",
    productSlugs: [
      "knit-polo-luxe",
      "washed-black-slim-jean",
      "minimal-white-sneakers",
      "mini-crossbody-bag",
      "merino-ribbed-turtleneck",
    ],
  },
  {
    slug: "resort-linen",
    title: "Resort Linen",
    description: "Breathable textures and soft tones for warm-weather city escapes.",
    coverSeed: "resort linen editorial lookbook",
    productSlugs: [
      "linen-relaxed-shirt",
      "silk-cami-top",
      "pleated-midi-skirt",
      "silk-square-scarf",
      "minimal-white-sneakers",
    ],
  },
  {
    slug: "after-dark-edit",
    title: "After Dark Edit",
    description: "Evening-ready pieces with bold texture and elegant structure.",
    coverSeed: "after dark editorial fashion",
    productSlugs: [
      "satin-column-dress",
      "cropped-leather-jacket",
      "leather-ankle-boots",
      "sculptural-hoop-earrings",
      "mini-crossbody-bag",
    ],
  },
  {
    slug: "utility-street",
    title: "Utility Street",
    description: "Technical and denim layers built for active urban routines.",
    coverSeed: "utility streetwear fashion lookbook",
    productSlugs: [
      "denim-utility-jacket",
      "tapered-technical-pants",
      "puffer-vest-midnight",
      "high-rise-straight-jean",
      "minimal-white-sneakers",
    ],
  },
];

async function main() {
  const adminEmail = process.env.MODERNFASHION_ADMIN_EMAIL || "admin@modernfashion.local";
  const adminPassword = process.env.MODERNFASHION_ADMIN_PASSWORD || "Admin@123456";

  const admin = await prisma.user.upsert({
    where: { email: adminEmail },
    update: {
      fullName: "ModernFashion Admin",
      role: "admin",
      passwordHash: await hashPassword(adminPassword),
    },
    create: {
      email: adminEmail,
      fullName: "ModernFashion Admin",
      role: "admin",
      passwordHash: await hashPassword(adminPassword),
    },
  });

  const categoryMap = new Map<string, string>();
  for (const category of categorySeeds) {
    const row = await prisma.category.upsert({
      where: { slug: category.slug },
      update: {
        name: category.name,
        description: category.description,
        sortOrder: category.sortOrder,
      },
      create: {
        slug: category.slug,
        name: category.name,
        description: category.description,
        sortOrder: category.sortOrder,
      },
    });
    categoryMap.set(category.slug, row.id);
  }

  const productMap = new Map<string, string>();
  for (const p of productSeeds) {
    const categoryId = categoryMap.get(p.categorySlug);
    if (!categoryId) {
      throw new Error(`Category missing for product ${p.slug}: ${p.categorySlug}`);
    }

    const product = await prisma.product.upsert({
      where: { slug: p.slug },
      update: {
        name: p.name,
        description: p.description,
        priceVnd: p.priceVnd,
        compareAtVnd: p.compareAtVnd,
        featured: Boolean(p.featured),
        isActive: true,
        categoryId,
      },
      create: {
        slug: p.slug,
        name: p.name,
        description: p.description,
        priceVnd: p.priceVnd,
        compareAtVnd: p.compareAtVnd,
        featured: Boolean(p.featured),
        isActive: true,
        categoryId,
      },
    });

    const variant = await prisma.productVariant.upsert({
      where: { sku: p.sku },
      update: {
        productId: product.id,
        size: p.size,
        color: p.color,
      },
      create: {
        productId: product.id,
        sku: p.sku,
        size: p.size,
        color: p.color,
      },
    });

    await prisma.inventory.upsert({
      where: { variantId: variant.id },
      update: { stockQty: p.stockQty },
      create: { variantId: variant.id, stockQty: p.stockQty },
    });

    const existingMedia = await prisma.productMedia.findFirst({
      where: { productId: product.id },
      orderBy: { sortOrder: "asc" },
    });

    if (!existingMedia) {
      await prisma.productMedia.create({
        data: {
          productId: product.id,
          sourceType: "curated",
          status: "ready",
          url: buildPlaceholderImage(`${p.name} studio product`, 1080, 1350),
          altText: p.name,
          sortOrder: 0,
        },
      });
    }

    productMap.set(p.slug, product.id);
  }

  for (const lookbook of lookbookSeeds) {
    const productIds = lookbook.productSlugs.map((slug) => productMap.get(slug)).filter((id): id is string => Boolean(id));

    const row = await prisma.lookbook.upsert({
      where: { slug: lookbook.slug },
      update: {
        title: lookbook.title,
        description: lookbook.description,
        published: true,
        coverImage: buildPlaceholderImage(lookbook.coverSeed, 1200, 1600),
      },
      create: {
        slug: lookbook.slug,
        title: lookbook.title,
        description: lookbook.description,
        published: true,
        coverImage: buildPlaceholderImage(lookbook.coverSeed, 1200, 1600),
      },
    });

    await prisma.lookbookItem.deleteMany({ where: { lookbookId: row.id } });

    for (const [index, productId] of productIds.entries()) {
      await prisma.lookbookItem.create({
        data: {
          lookbookId: row.id,
          productId,
          sortOrder: index,
          caption: `Styled in ${lookbook.title}`,
        },
      });
    }
  }

  const faqSeeds = [
    {
      question: "How long does shipping take?",
      answer: "Metro delivery usually takes 1-2 business days, nationwide 2-4 business days.",
    },
    {
      question: "Can I exchange size after receiving?",
      answer: "Yes. Size exchange is supported within 7 days if items remain unworn with tags.",
    },
    {
      question: "Do you support cash on delivery?",
      answer: "Yes. COD and bank transfer are both available at checkout.",
    },
    {
      question: "How do I choose the right fit?",
      answer: "Use the product size guide and ask our chatbot for fit recommendations by height and weight.",
    },
    {
      question: "Can I use virtual try-on from mobile?",
      answer: "Yes. The try-on beta supports mobile uploads and queued preview rendering.",
    },
    {
      question: "Do you have a membership program?",
      answer: "Members receive early access to drops and selected seasonal promotions.",
    },
  ];

  for (const [index, faq] of faqSeeds.entries()) {
    const existing = await prisma.fAQ.findFirst({ where: { question: faq.question } });
    if (existing) {
      await prisma.fAQ.update({
        where: { id: existing.id },
        data: {
          answer: faq.answer,
          sortOrder: index,
          isPublic: true,
        },
      });
    } else {
      await prisma.fAQ.create({
        data: {
          question: faq.question,
          answer: faq.answer,
          sortOrder: index,
          isPublic: true,
        },
      });
    }
  }

  await prisma.postCategory.upsert({
    where: { slug: "style-journal" },
    update: { name: "Style Journal" },
    create: { slug: "style-journal", name: "Style Journal" },
  });

  const postCategory = await prisma.postCategory.findUniqueOrThrow({ where: { slug: "style-journal" } });

  const postSeeds = [
    {
      slug: "spring-layering-ideas",
      title: "Spring Layering Ideas for City Looks",
      excerpt: "Three practical formulas to keep outfits polished while staying breathable.",
      content:
        "Start with a lightweight base, add one structured layer, and finish with contrast in texture. Keep one statement accessory to anchor the look.",
      coverSeed: "spring layering city fashion",
    },
    {
      slug: "capsule-wardrobe-12-pieces",
      title: "Build a 12-Piece Capsule Wardrobe",
      excerpt: "A compact edit that still covers work, weekend, and evening styling.",
      content:
        "Focus on neutral tailoring, one denim block, two knit layers, and accessories that can rotate across outfits. Prioritize fit and fabric over quantity.",
      coverSeed: "capsule wardrobe editorial",
    },
    {
      slug: "smart-casual-fit-guide",
      title: "Smart Casual Fit Guide",
      excerpt: "How to balance relaxed comfort with elevated structure in daily outfits.",
      content:
        "Pair relaxed bottoms with a sharp top layer, keep lengths intentional, and use footwear to define dress level. Fit harmony creates premium visual weight.",
      coverSeed: "smart casual fit guide",
    },
  ];

  for (const post of postSeeds) {
    await prisma.post.upsert({
      where: { slug: post.slug },
      update: {
        title: post.title,
        excerpt: post.excerpt,
        content: post.content,
        published: true,
        categoryId: postCategory.id,
        authorId: admin.id,
        coverImage: buildPlaceholderImage(post.coverSeed, 1400, 900),
      },
      create: {
        slug: post.slug,
        title: post.title,
        excerpt: post.excerpt,
        content: post.content,
        published: true,
        categoryId: postCategory.id,
        authorId: admin.id,
        coverImage: buildPlaceholderImage(post.coverSeed, 1400, 900),
      },
    });
  }

  const knowledgeSeeds = [
    {
      key: "return-policy",
      title: "Return policy",
      content: "Items can be exchanged within 7 days. Refunds are reviewed for defects or fulfillment mistakes.",
      category: "policy",
    },
    {
      key: "size-advice",
      title: "Size advisory",
      content: "Provide your height, weight, and fit preference; the stylist bot will suggest suitable size and silhouette.",
      category: "styling",
    },
    {
      key: "shipping-policy",
      title: "Shipping policy",
      content: "We ship nationwide with tracking codes. Metro: 1-2 days, other provinces: 2-4 days.",
      category: "delivery",
    },
    {
      key: "care-guide",
      title: "Garment care guide",
      content: "Use gentle wash cycles, avoid high heat drying, and steam tailored items to preserve shape.",
      category: "care",
    },
  ];

  for (const entry of knowledgeSeeds) {
    await prisma.chatbotKnowledge.upsert({
      where: { key: entry.key },
      update: {
        title: entry.title,
        content: entry.content,
        category: entry.category,
        isPublic: true,
      },
      create: {
        key: entry.key,
        title: entry.title,
        content: entry.content,
        category: entry.category,
        isPublic: true,
      },
    });
  }

  await prisma.storeSetting.upsert({
    where: { key: "theme_key" },
    update: { value: "luxury_editorial" },
    create: { key: "theme_key", value: "luxury_editorial" },
  });

  console.log("ModernFashion seed complete", {
    adminEmail,
    defaultPassword: adminPassword,
    categoryCount: categorySeeds.length,
    productCount: productSeeds.length,
    lookbookCount: lookbookSeeds.length,
  });
}

main()
  .catch((error) => {
    console.error(error);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
