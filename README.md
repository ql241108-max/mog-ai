# MOG AI — App Chấm điểm Khuôn mặt & Lộ trình Phát triển (Gemini API)

Dự án đã được dựng sẵn khung chạy hoàn chỉnh bằng **Python FastAPI + Gemini API**, nạp trực tiếp bộ cơ sở tri thức từ 25 tài liệu của bạn trong `knowledge_base/`.

## Cấu trúc thư mục
- `knowledge_base/rules_and_cases.json`: Cơ sở dữ liệu chấm điểm (6 nhóm) & 20 bộ trường hợp – lời khuyên chuẩn hóa.
- `knowledge_base/system_prompt.md`: Prompt hệ thống ép Gemini chấm điểm khách quan và trả về JSON chặt chẽ.
- `knowledge_base/docs_index.md`: Mục lục kiểm soát 26 tài liệu nguồn.
- `app.py`: Máy chủ FastAPI nhận ảnh, nạp tri thức, gọi Gemini (`gemini-2.5-flash`) và trả kết quả JSON.
- `static/index.html`: Giao diện Web tải ảnh thẳng/nghiêng, nhập tuổi/mục tiêu và xem điểm + lộ trình 3 giai đoạn.

## Cách chạy nhanh (mở thư mục này trong Antigravity hoặc PowerShell)

1. **Cài thư viện:**
   ```bash
   pip install -r requirements.txt
   ```
2. **Tạo file `.env` trong thư mục gốc `mog` với nội dung:**
   ```env
   GEMINI_API_KEY=your_gemini_api_key_here
   GEMINI_MODEL=gemini-2.5-flash
   ```
   (Lấy API key trên Google AI Studio và thay vào `your_gemini_api_key_here`.)
3. **Chạy máy chủ:**
   ```bash
   python app.py
   ```
4. **Mở trình duyệt:** Truy cập địa chỉ `127.0.0.1:8000` để tải ảnh lên và kiểm thử.

## Hướng nâng cấp tiếp trên Antigravity
- Tích hợp `@mediapipe/tasks-vision` (Face Landmarker 478 điểm) ngay trên trình duyệt để tự động đo **ESR (0.45–0.47)**, độ đối xứng hai bên mặt và **Gonial Angle (115°–130°)** trước khi gửi sang Gemini.
- Thêm lịch sử theo dõi tiến trình (SQLite hoặc Supabase) để so sánh điểm số sau 30–90 ngày.
- Thêm chế độ chụp trực tiếp bằng webcam/camera điện thoại có khung căn mặt.
