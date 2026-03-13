import { FormEvent, useEffect, useMemo, useState } from "react";
import { api, getErrorMessage } from "../lib/api";
import { usePageMeta } from "../lib/usePageMeta";

type ProductForm = {
  name: string;
  description: string;
  priceVnd: number;
  categoryId: string;
  sku: string;
  stockQty: number;
  imageUrl: string;
};

type ImageGenForm = {
  productId: string;
  prompt: string;
  width: number;
  height: number;
  style: string;
  force: boolean;
};

export function AdminPage() {
  usePageMeta({
    title: "Admin",
    description: "ModernFashion admin dashboard for operations, catalog, and content management.",
    noIndex: true,
  });

  const [dashboard, setDashboard] = useState<any>(null);
  const [categories, setCategories] = useState<any[]>([]);
  const [products, setProducts] = useState<any[]>([]);
  const [themeKey, setThemeKey] = useState("luxury_editorial");
  const [themeMessage, setThemeMessage] = useState("");
  const [message, setMessage] = useState("");
  const [imageMessage, setImageMessage] = useState("");
  const [jobs, setJobs] = useState<any[]>([]);
  const [jobsLoading, setJobsLoading] = useState(false);

  const [form, setForm] = useState<ProductForm>({
    name: "",
    description: "",
    priceVnd: 0,
    categoryId: "",
    sku: "",
    stockQty: 0,
    imageUrl: "",
  });

  const [imageForm, setImageForm] = useState<ImageGenForm>({
    productId: "",
    prompt: "",
    width: 768,
    height: 1024,
    style: "editorial",
    force: false,
  });

  const productLookup = useMemo(() => {
    const map = new Map<string, any>();
    for (const item of products) {
      map.set(item.id, item);
    }
    return map;
  }, [products]);

  async function loadImageJobs() {
    setJobsLoading(true);
    try {
      const res = await api.get("/admin/image-gen/jobs", { params: { limit: 30 } });
      setJobs(res.data?.data || []);
    } catch (error) {
      setImageMessage(getErrorMessage(error));
    } finally {
      setJobsLoading(false);
    }
  }

  async function load() {
    try {
      const [d, c, p, t] = await Promise.all([
        api.get("/admin/dashboard"),
        api.get("/admin/categories"),
        api.get("/admin/products"),
        api.get("/admin/settings/theme"),
      ]);

      const productItems = p.data?.data?.items || [];

      setDashboard(d.data?.data || null);
      setCategories(c.data?.data || []);
      setProducts(productItems);
      setThemeKey(t.data?.data?.themeKey || "luxury_editorial");
      setMessage("");

      if (!imageForm.productId && productItems[0]) {
        const first = productItems[0];
        setImageForm((prev) => ({
          ...prev,
          productId: first.id,
          prompt: `Premium e-commerce fashion photography, Product: ${first.name}, single item only, full garment visible, centered composition, neutral warm-gray studio background, softbox lighting, realistic fabric texture, no text, no logo, no watermark`,
        }));
      }

      await loadImageJobs();
    } catch (error) {
      setMessage(getErrorMessage(error));
    }
  }

  useEffect(() => {
    void load();
  }, []);

  useEffect(() => {
    const timer = setInterval(() => {
      void loadImageJobs();
    }, 5000);
    return () => clearInterval(timer);
  }, []);

  async function createProduct(e: FormEvent) {
    e.preventDefault();
    try {
      await api.post("/admin/products", form);
      setForm({ name: "", description: "", priceVnd: 0, categoryId: "", sku: "", stockQty: 0, imageUrl: "" });
      await load();
    } catch (error) {
      setMessage(getErrorMessage(error));
    }
  }

  async function saveTheme() {
    try {
      await api.put("/admin/settings/theme", { themeKey });
      setThemeMessage("Theme saved.");
    } catch (error) {
      setThemeMessage(getErrorMessage(error));
    }
  }

  async function enqueueImageJob(e: FormEvent) {
    e.preventDefault();
    setImageMessage("");
    try {
      const res = await api.post("/admin/image-gen/generate", imageForm);
      const data = res.data?.data;
      const statusText = data?.reused
        ? `Reused existing job ${data?.jobId}`
        : `Queued image job ${data?.jobId}`;
      setImageMessage(statusText);
      await loadImageJobs();
    } catch (error) {
      setImageMessage(getErrorMessage(error));
    }
  }

  async function requeueJob(jobId: string) {
    try {
      await api.post(`/admin/image-gen/jobs/${jobId}/requeue`);
      await loadImageJobs();
    } catch (error) {
      setImageMessage(getErrorMessage(error));
    }
  }

  async function enqueueCatalogBatch() {
    setImageMessage("");
    try {
      const res = await api.post("/admin/image-gen/generate-batch", {
        productIds: products.map((item) => item.id),
        promptTemplate:
          "Premium e-commerce fashion photography, Product: {{name}}, Category: {{category}}, single item only, full garment visible, centered composition, neutral warm-gray studio background, softbox lighting, realistic fabric texture, sharp detail, vertical 4:5 frame, no text, no logo, no watermark",
        width: imageForm.width,
        height: imageForm.height,
        style: imageForm.style,
        force: imageForm.force,
      });
      const data = res.data?.data || {};
      setImageMessage(`Batch queued=${data.queued || 0}, reused=${data.reused || 0}, skipped=${data.skipped || 0}`);
      await loadImageJobs();
    } catch (error) {
      setImageMessage(getErrorMessage(error));
    }
  }

  return (
    <div className="mf-page">
      <h1>Admin CMS</h1>
      {message ? <p>{message}</p> : null}

      {dashboard ? (
        <section className="mf-admin-grid">
          <article className="mf-panel">
            <h4>Users</h4>
            <p>{dashboard.users}</p>
          </article>
          <article className="mf-panel">
            <h4>Products</h4>
            <p>{dashboard.products}</p>
          </article>
          <article className="mf-panel">
            <h4>Orders</h4>
            <p>{dashboard.orders}</p>
          </article>
          <article className="mf-panel">
            <h4>Open contacts</h4>
            <p>{dashboard.openContacts}</p>
          </article>
        </section>
      ) : null}

      <section className="mf-panel">
        <h3>Theme Preview Switch</h3>
        <div className="mf-inline-actions">
          <select value={themeKey} onChange={(e) => setThemeKey(e.target.value)}>
            <option value="luxury_editorial">Luxury Editorial</option>
            <option value="street_neon">Street Neon</option>
            <option value="minimal_sand">Minimal Sand</option>
          </select>
          <button onClick={() => void saveTheme()} className="mf-btn">
            Save theme
          </button>
        </div>
        {themeMessage ? <p>{themeMessage}</p> : null}
      </section>

      <section className="mf-panel">
        <h3>Image Generation Queue</h3>
        <form className="mf-form" onSubmit={enqueueImageJob}>
          <label>
            Product
            <select
              value={imageForm.productId}
              onChange={(e) => {
                const productId = e.target.value;
                const product = productLookup.get(productId);
                setImageForm((prev) => ({
                  ...prev,
                  productId,
                  prompt: prev.prompt.trim()
                    ? prev.prompt
                    : `Premium e-commerce fashion photography, Product: ${product?.name || "item"}, single item only, full garment visible, centered composition, neutral warm-gray studio background, softbox lighting, realistic fabric texture, no text, no logo, no watermark`,
                }));
              }}
              required
            >
              <option value="">Select product</option>
              {products.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name}
                </option>
              ))}
            </select>
          </label>

          <label>
            Prompt
            <textarea
              value={imageForm.prompt}
              onChange={(e) => setImageForm((s) => ({ ...s, prompt: e.target.value }))}
              required
            />
          </label>

          <div className="mf-inline-actions">
            <label>
              Width
              <input
                type="number"
                value={imageForm.width}
                onChange={(e) => setImageForm((s) => ({ ...s, width: Number(e.target.value) || 768 }))}
              />
            </label>
            <label>
              Height
              <input
                type="number"
                value={imageForm.height}
                onChange={(e) => setImageForm((s) => ({ ...s, height: Number(e.target.value) || 1024 }))}
              />
            </label>
            <label>
              Style
              <input value={imageForm.style} onChange={(e) => setImageForm((s) => ({ ...s, style: e.target.value }))} />
            </label>
          </div>

          <label>
            <input
              type="checkbox"
              checked={imageForm.force}
              onChange={(e) => setImageForm((s) => ({ ...s, force: e.target.checked }))}
            />
            Force regenerate even if duplicate exists
          </label>

          <div className="mf-inline-actions">
            <button className="mf-btn" type="submit">
              Enqueue image job
            </button>
            <button className="mf-btn" type="button" onClick={() => void enqueueCatalogBatch()}>
              Queue all catalog items
            </button>
            <button className="mf-btn mf-btn-ghost" type="button" onClick={() => void loadImageJobs()}>
              Refresh jobs
            </button>
          </div>
        </form>

        {imageMessage ? <p>{imageMessage}</p> : null}
      </section>

      <section className="mf-panel">
        <h3>Image Jobs</h3>
        {jobsLoading ? <p>Loading jobs...</p> : null}
        <div className="mf-table-wrap">
          <table className="mf-table">
            <thead>
              <tr>
                <th>Job</th>
                <th>Product</th>
                <th>Status</th>
                <th>Attempt</th>
                <th>Preview</th>
                <th>Action</th>
              </tr>
            </thead>
            <tbody>
              {jobs.map((job) => (
                <tr key={job.id}>
                  <td>{job.id.slice(0, 10)}...</td>
                  <td>{job.product?.name || job.productId}</td>
                  <td>{job.status}</td>
                  <td>
                    {job.attemptCount}/{job.maxAttempts}
                  </td>
                  <td>
                    {job.resultMedia?.url ? (
                      <a href={job.resultMedia.url} target="_blank" rel="noreferrer">
                        View
                      </a>
                    ) : (
                      "-"
                    )}
                  </td>
                  <td>
                    {job.status === "failed" ? (
                      <button className="mf-btn mf-btn-ghost" onClick={() => void requeueJob(job.id)}>
                        Requeue
                      </button>
                    ) : (
                      "-"
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="mf-panel">
        <h3>Create product</h3>
        <form className="mf-form" onSubmit={createProduct}>
          <label>
            Name
            <input value={form.name} onChange={(e) => setForm((s) => ({ ...s, name: e.target.value }))} required />
          </label>
          <label>
            Description
            <textarea value={form.description} onChange={(e) => setForm((s) => ({ ...s, description: e.target.value }))} required />
          </label>
          <label>
            Category
            <select value={form.categoryId} onChange={(e) => setForm((s) => ({ ...s, categoryId: e.target.value }))} required>
              <option value="">Select category</option>
              {categories.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            Price VND
            <input type="number" value={form.priceVnd} onChange={(e) => setForm((s) => ({ ...s, priceVnd: Number(e.target.value) }))} required />
          </label>
          <label>
            SKU
            <input value={form.sku} onChange={(e) => setForm((s) => ({ ...s, sku: e.target.value }))} required />
          </label>
          <label>
            Stock qty
            <input type="number" value={form.stockQty} onChange={(e) => setForm((s) => ({ ...s, stockQty: Number(e.target.value) }))} />
          </label>
          <label>
            Image URL
            <input value={form.imageUrl} onChange={(e) => setForm((s) => ({ ...s, imageUrl: e.target.value }))} />
          </label>

          <button className="mf-btn" type="submit">
            Create
          </button>
        </form>
      </section>

      <section>
        <h3>Latest products</h3>
        <div className="mf-table-wrap">
          <table className="mf-table">
            <thead>
              <tr>
                <th>Name</th>
                <th>Price</th>
                <th>Status</th>
                <th>Category</th>
              </tr>
            </thead>
            <tbody>
              {products.slice(0, 12).map((p) => (
                <tr key={p.id}>
                  <td>{p.name}</td>
                  <td>{p.priceVnd}</td>
                  <td>{p.isActive ? "active" : "inactive"}</td>
                  <td>{p.category?.name}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
